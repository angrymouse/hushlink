package alerts

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"encore.dev/rlog"
	"encore.dev/storage/sqldb"
	webpush "github.com/SherClockHolmes/webpush-go"
)

var tokenPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{12,128}$`)

type AlertState string

const (
	AlertStateInactive AlertState = "inactive"
	AlertStateEnabling AlertState = "enabling"
	AlertStateEnabled  AlertState = "enabled"
)

type LocationPayload struct {
	Latitude   float64   `json:"latitude"`
	Longitude  float64   `json:"longitude"`
	Accuracy   float64   `json:"accuracy"`
	Altitude   *float64  `json:"altitude,omitempty"`
	Heading    *float64  `json:"heading,omitempty"`
	Speed      *float64  `json:"speed,omitempty"`
	RecordedAt time.Time `json:"recorded_at"`
}

type ChannelStatusResponse struct {
	State           AlertState       `json:"state"`
	Token           string           `json:"token"`
	Active          bool             `json:"active"`
	EnablingAt      *time.Time       `json:"enabling_at,omitempty"`
	ActivatedAt     *time.Time       `json:"activated_at,omitempty"`
	LastLocation    *LocationPayload `json:"last_location,omitempty"`
	LastLocationAt  *time.Time       `json:"last_location_at,omitempty"`
	SubscriberCount int              `json:"subscriber_count"`
}

type RegisterOwnerChannelParams struct {
	Token       string `json:"token"`
	OwnerSecret string `json:"owner_secret"`
}

type WatchStatusParams struct {
	Token string `json:"token"`
}

type PushSubscriptionKeys struct {
	P256dh string `json:"p256dh"`
	Auth   string `json:"auth"`
}

type PushSubscriptionPayload struct {
	Endpoint string               `json:"endpoint"`
	Keys     PushSubscriptionKeys `json:"keys"`
}

type SubscribeWatcherParams struct {
	Token        string                  `json:"token"`
	Subscription PushSubscriptionPayload `json:"subscription"`
}

type UnsubscribeWatcherParams struct {
	Token    string `json:"token"`
	Endpoint string `json:"endpoint"`
}

type PushConfigResponse struct {
	PublicKey string `json:"public_key"`
}

type ActivateAlertParams struct {
	Token       string           `json:"token"`
	OwnerSecret string           `json:"owner_secret"`
	Location    *LocationPayload `json:"location,omitempty"`
}

type BeginAlertParams struct {
	Token       string           `json:"token"`
	OwnerSecret string           `json:"owner_secret"`
	Location    *LocationPayload `json:"location,omitempty"`
}

type UpdateLocationParams struct {
	Token       string          `json:"token"`
	OwnerSecret string          `json:"owner_secret"`
	Location    LocationPayload `json:"location"`
}

type ResolveAlertParams struct {
	Token       string `json:"token"`
	OwnerSecret string `json:"owner_secret"`
}

type DeleteOwnerChannelParams struct {
	Token       string `json:"token"`
	OwnerSecret string `json:"owner_secret"`
}

type OwnerStatusParams struct {
	Token       string `json:"token"`
	OwnerSecret string `json:"owner_secret"`
}

type storedSubscription struct {
	Endpoint string
	P256dh   string
	Auth     string
}

type vapidKeys struct {
	PublicKey  string
	PrivateKey string
}

var (
	vapidOnce sync.Once
	vapidCfg  vapidKeys
	vapidErr  error
)

func logInfo(msg string, keysAndValues ...any) {
	defer func() {
		_ = recover()
	}()
	rlog.Info(msg, keysAndValues...)
}

func logError(msg string, keysAndValues ...any) {
	defer func() {
		_ = recover()
	}()
	rlog.Error(msg, keysAndValues...)
}

// RegisterOwnerChannel provisions or reuses a watcher channel for the owner.
//
//encore:api public method=POST path=/alerts/owner/register
func RegisterOwnerChannel(ctx context.Context, req *RegisterOwnerChannelParams) (*ChannelStatusResponse, error) {
	token, err := validateToken(req.Token)
	if err != nil {
		return nil, err
	}
	ownerSecret, err := validateToken(req.OwnerSecret)
	if err != nil {
		return nil, err
	}

	if err := registerOwnerChannel(ctx, token, ownerSecret); err != nil {
		return nil, err
	}

	return loadChannelStatus(ctx, token)
}

// WatchStatus returns the current alert state and last known location for a shared watcher link.
//
//encore:api public method=POST path=/alerts/watch/status
func WatchStatus(ctx context.Context, req *WatchStatusParams) (*ChannelStatusResponse, error) {
	token, err := validateToken(req.Token)
	if err != nil {
		return nil, err
	}

	if err := ensurePublicChannel(ctx, token); err != nil {
		return nil, err
	}

	return loadChannelStatus(ctx, token)
}

// OwnerStatus returns the current owner-visible alert state for this watcher channel.
//
//encore:api public method=POST path=/alerts/owner/status
func OwnerStatus(ctx context.Context, req *OwnerStatusParams) (*ChannelStatusResponse, error) {
	token, err := validateToken(req.Token)
	if err != nil {
		return nil, err
	}
	ownerSecret, err := validateToken(req.OwnerSecret)
	if err != nil {
		return nil, err
	}

	if _, err := assertOwnerChannelState(ctx, token, ownerSecret); err != nil {
		return nil, err
	}

	return loadChannelStatus(ctx, token)
}

// PushConfig returns the VAPID public key for browser push subscriptions.
//
//encore:api public method=POST path=/alerts/push/config
func PushConfig(ctx context.Context) (*PushConfigResponse, error) {
	keys, err := getVAPIDKeys()
	if err != nil {
		logError("push config failed", "err", err)
		return nil, err
	}
	logInfo("push config served", "public_key_len", len(keys.PublicKey))
	return &PushConfigResponse{PublicKey: keys.PublicKey}, nil
}

// SubscribeWatcher stores a browser push subscription for a watcher link.
//
//encore:api public method=POST path=/alerts/watch/subscribe
func SubscribeWatcher(ctx context.Context, req *SubscribeWatcherParams) error {
	token, err := validateToken(req.Token)
	if err != nil {
		logError("watch subscribe invalid token", "err", err)
		return err
	}
	if strings.TrimSpace(req.Subscription.Endpoint) == "" || strings.TrimSpace(req.Subscription.Keys.Auth) == "" || strings.TrimSpace(req.Subscription.Keys.P256dh) == "" {
		logError("watch subscribe invalid payload", "token", token)
		return fmt.Errorf("invalid push subscription")
	}

	if err := ensurePublicChannel(ctx, token); err != nil {
		logError("watch subscribe ensure channel failed", "token", token, "err", err)
		return err
	}

	_, err = alertdb.Exec(ctx, `
		INSERT INTO watch_subscriptions (channel_token, endpoint, p256dh, auth, updated_at)
		VALUES ($1, $2, $3, $4, NOW())
		ON CONFLICT (channel_token, endpoint)
		DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, updated_at = NOW()
	`, token, req.Subscription.Endpoint, req.Subscription.Keys.P256dh, req.Subscription.Keys.Auth)
	if err != nil {
		logError("watch subscribe failed", "token", token, "endpoint", req.Subscription.Endpoint, "err", err)
		return err
	}
	logInfo("watch subscribed", "token", token, "endpoint", req.Subscription.Endpoint)
	return err
}

// UnsubscribeWatcher removes a browser push subscription from a watcher link.
//
//encore:api public method=POST path=/alerts/watch/unsubscribe
func UnsubscribeWatcher(ctx context.Context, req *UnsubscribeWatcherParams) error {
	token, err := validateToken(req.Token)
	if err != nil {
		return err
	}
	if strings.TrimSpace(req.Endpoint) == "" {
		return fmt.Errorf("missing endpoint")
	}

	return deleteSubscription(ctx, token, req.Endpoint)
}

// ActivateAlert marks a watcher channel active and sends push notifications.
//
//encore:api public method=POST path=/alerts/owner/activate
func ActivateAlert(ctx context.Context, req *ActivateAlertParams) (*ChannelStatusResponse, error) {
	token, err := validateToken(req.Token)
	if err != nil {
		return nil, err
	}
	ownerSecret, err := validateToken(req.OwnerSecret)
	if err != nil {
		return nil, err
	}

	previousState, err := assertOwnerChannelState(ctx, token, ownerSecret)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	if req.Location != nil {
		if req.Location.RecordedAt.IsZero() {
			req.Location.RecordedAt = now
		}
		_, err = alertdb.Exec(ctx, `
			UPDATE watch_channels
			SET state = 'enabled',
			    active = TRUE,
			    enabling_at = NULL,
			    activated_at = $2,
			    last_latitude = $3,
			    last_longitude = $4,
			    last_accuracy = $5,
			    last_altitude = $6,
			    last_heading = $7,
			    last_speed = $8,
			    last_location_at = $9,
			    updated_at = $9
			WHERE token = $1
		`, token, now, req.Location.Latitude, req.Location.Longitude, req.Location.Accuracy, req.Location.Altitude, req.Location.Heading, req.Location.Speed, req.Location.RecordedAt)
	} else {
		_, err = alertdb.Exec(ctx, `
			UPDATE watch_channels
			SET state = 'enabled',
			    active = TRUE,
			    enabling_at = NULL,
			    activated_at = $2,
			    updated_at = $2
			WHERE token = $1
		`, token, now)
	}
	if err != nil {
		return nil, err
	}

	if previousState != AlertStateEnabled {
		go sendChannelNotifications(token)
	}

	return loadChannelStatus(ctx, token)
}

// BeginAlert marks a watcher channel as enabling and waits for the owner client
// to either cancel or confirm activation.
//
//encore:api public method=POST path=/alerts/owner/begin
func BeginAlert(ctx context.Context, req *BeginAlertParams) (*ChannelStatusResponse, error) {
	token, err := validateToken(req.Token)
	if err != nil {
		return nil, err
	}
	ownerSecret, err := validateToken(req.OwnerSecret)
	if err != nil {
		return nil, err
	}

	previousState, err := assertOwnerChannelState(ctx, token, ownerSecret)
	if err != nil {
		return nil, err
	}
	if previousState == AlertStateEnabled || previousState == AlertStateEnabling {
		return loadChannelStatus(ctx, token)
	}

	now := time.Now().UTC()
	if req.Location != nil {
		if req.Location.RecordedAt.IsZero() {
			req.Location.RecordedAt = now
		}
		_, err = alertdb.Exec(ctx, `
			UPDATE watch_channels
			SET state = 'enabling',
			    active = FALSE,
			    enabling_at = $2,
			    activated_at = NULL,
			    last_latitude = $3,
			    last_longitude = $4,
			    last_accuracy = $5,
			    last_altitude = $6,
			    last_heading = $7,
			    last_speed = $8,
			    last_location_at = $9,
			    updated_at = $9
			WHERE token = $1
		`, token, now, req.Location.Latitude, req.Location.Longitude, req.Location.Accuracy, req.Location.Altitude, req.Location.Heading, req.Location.Speed, req.Location.RecordedAt)
	} else {
		_, err = alertdb.Exec(ctx, `
			UPDATE watch_channels
			SET state = 'enabling',
			    active = FALSE,
			    enabling_at = $2,
			    activated_at = NULL,
			    updated_at = $2
			WHERE token = $1
		`, token, now)
	}
	if err != nil {
		return nil, err
	}

	return loadChannelStatus(ctx, token)
}

// UpdateLocation writes a fresh GPS fix for an active watcher channel.
//
//encore:api public method=POST path=/alerts/owner/location
func UpdateLocation(ctx context.Context, req *UpdateLocationParams) (*ChannelStatusResponse, error) {
	token, err := validateToken(req.Token)
	if err != nil {
		return nil, err
	}
	ownerSecret, err := validateToken(req.OwnerSecret)
	if err != nil {
		return nil, err
	}
	if req.Location.RecordedAt.IsZero() {
		req.Location.RecordedAt = time.Now().UTC()
	}

	if _, err := assertOwnerChannelState(ctx, token, ownerSecret); err != nil {
		return nil, err
	}

	_, err = alertdb.Exec(ctx, `
		UPDATE watch_channels
		SET last_latitude = $2,
		    last_longitude = $3,
		    last_accuracy = $4,
		    last_altitude = $5,
		    last_heading = $6,
		    last_speed = $7,
		    last_location_at = $8,
		    updated_at = $8
		WHERE token = $1
	`, token, req.Location.Latitude, req.Location.Longitude, req.Location.Accuracy, req.Location.Altitude, req.Location.Heading, req.Location.Speed, req.Location.RecordedAt)
	if err != nil {
		return nil, err
	}

	return loadChannelStatus(ctx, token)
}

// ResolveAlert marks a watcher channel inactive.
//
//encore:api public method=POST path=/alerts/owner/resolve
func ResolveAlert(ctx context.Context, req *ResolveAlertParams) (*ChannelStatusResponse, error) {
	token, err := validateToken(req.Token)
	if err != nil {
		return nil, err
	}
	ownerSecret, err := validateToken(req.OwnerSecret)
	if err != nil {
		return nil, err
	}

	if _, err := assertOwnerChannelState(ctx, token, ownerSecret); err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	_, err = alertdb.Exec(ctx, `
		UPDATE watch_channels
		SET state = 'inactive',
		    active = FALSE,
		    enabling_at = NULL,
		    activated_at = NULL,
		    updated_at = $2
		WHERE token = $1
	`, token, now)
	if err != nil {
		return nil, err
	}

	return loadChannelStatus(ctx, token)
}

// DeleteOwnerChannel removes the owner's watcher channel and its linked subscriptions.
//
//encore:api public method=POST path=/alerts/owner/delete
func DeleteOwnerChannel(ctx context.Context, req *DeleteOwnerChannelParams) error {
	token, err := validateToken(req.Token)
	if err != nil {
		return err
	}
	ownerSecret, err := validateToken(req.OwnerSecret)
	if err != nil {
		return err
	}

	var existingOwnerSecret sql.NullString
	err = alertdb.QueryRow(ctx, `
		SELECT owner_secret
		FROM watch_channels
		WHERE token = $1
	`, token).Scan(&existingOwnerSecret)
	switch {
	case errors.Is(err, sqldb.ErrNoRows):
		return nil
	case err != nil:
		return err
	case !existingOwnerSecret.Valid || strings.TrimSpace(existingOwnerSecret.String) == "":
		return fmt.Errorf("invalid owner secret")
	case existingOwnerSecret.String != ownerSecret:
		return fmt.Errorf("invalid owner secret")
	}

	_, err = alertdb.Exec(ctx, `
		DELETE FROM watch_channels
		WHERE token = $1 AND owner_secret = $2
	`, token, ownerSecret)
	return err
}

func validateToken(value string) (string, error) {
	token := strings.TrimSpace(value)
	if !tokenPattern.MatchString(token) {
		return "", fmt.Errorf("invalid token")
	}
	return token, nil
}

func ensurePublicChannel(ctx context.Context, token string) error {
	_, err := alertdb.Exec(ctx, `
		INSERT INTO watch_channels (token, updated_at)
		VALUES ($1, NOW())
		ON CONFLICT (token) DO NOTHING
	`, token)
	return err
}

func registerOwnerChannel(ctx context.Context, token, ownerSecret string) error {
	var existing sql.NullString
	err := alertdb.QueryRow(ctx, `
		SELECT owner_secret
		FROM watch_channels
		WHERE token = $1
	`, token).Scan(&existing)
	switch {
	case errors.Is(err, sqldb.ErrNoRows):
		_, err = alertdb.Exec(ctx, `
			INSERT INTO watch_channels (token, owner_secret, updated_at)
			VALUES ($1, $2, NOW())
		`, token, ownerSecret)
		return err
	case err != nil:
		return err
	case existing.Valid && existing.String != ownerSecret:
		return fmt.Errorf("invalid owner secret")
	default:
		_, err = alertdb.Exec(ctx, `
			UPDATE watch_channels
			SET owner_secret = $2,
			    updated_at = NOW()
			WHERE token = $1
		`, token, ownerSecret)
		return err
	}
}

func assertOwnerChannelState(ctx context.Context, token, ownerSecret string) (AlertState, error) {
	if err := registerOwnerChannel(ctx, token, ownerSecret); err != nil {
		return AlertStateInactive, err
	}

	var state string
	err := alertdb.QueryRow(ctx, `
		SELECT state
		FROM watch_channels
		WHERE token = $1 AND owner_secret = $2
	`, token, ownerSecret).Scan(&state)
	if errors.Is(err, sqldb.ErrNoRows) {
		return AlertStateInactive, fmt.Errorf("invalid owner secret")
	}
	if err != nil {
		return AlertStateInactive, err
	}
	return normalizeAlertState(state), nil
}

func loadChannelStatus(ctx context.Context, token string) (*ChannelStatusResponse, error) {
	var (
		state          string
		enablingAt     sql.NullTime
		active         bool
		activatedAt    sql.NullTime
		lastLatitude   sql.NullFloat64
		lastLongitude  sql.NullFloat64
		lastAccuracy   sql.NullFloat64
		lastAltitude   sql.NullFloat64
		lastHeading    sql.NullFloat64
		lastSpeed      sql.NullFloat64
		lastLocationAt sql.NullTime
	)

	err := alertdb.QueryRow(ctx, `
		SELECT state,
		       enabling_at,
		       active,
		       activated_at,
		       last_latitude,
		       last_longitude,
		       last_accuracy,
		       last_altitude,
		       last_heading,
		       last_speed,
		       last_location_at
		FROM watch_channels
		WHERE token = $1
	`, token).Scan(
		&state,
		&enablingAt,
		&active,
		&activatedAt,
		&lastLatitude,
		&lastLongitude,
		&lastAccuracy,
		&lastAltitude,
		&lastHeading,
		&lastSpeed,
		&lastLocationAt,
	)
	if errors.Is(err, sqldb.ErrNoRows) {
		return &ChannelStatusResponse{
			State:  AlertStateInactive,
			Token:  token,
			Active: false,
		}, nil
	}
	if err != nil {
		return nil, err
	}

	status := &ChannelStatusResponse{
		State:  normalizeAlertState(state),
		Token:  token,
		Active: active,
	}
	status.Active = status.State == AlertStateEnabled
	if enablingAt.Valid {
		ts := enablingAt.Time.UTC()
		status.EnablingAt = &ts
	}
	if activatedAt.Valid {
		ts := activatedAt.Time.UTC()
		status.ActivatedAt = &ts
	}
	if lastLocationAt.Valid && lastLatitude.Valid && lastLongitude.Valid && lastAccuracy.Valid {
		ts := lastLocationAt.Time.UTC()
		status.LastLocationAt = &ts
		status.LastLocation = &LocationPayload{
			Latitude:   lastLatitude.Float64,
			Longitude:  lastLongitude.Float64,
			Accuracy:   lastAccuracy.Float64,
			RecordedAt: ts,
		}
		if lastAltitude.Valid {
			value := lastAltitude.Float64
			status.LastLocation.Altitude = &value
		}
		if lastHeading.Valid {
			value := lastHeading.Float64
			status.LastLocation.Heading = &value
		}
		if lastSpeed.Valid {
			value := lastSpeed.Float64
			status.LastLocation.Speed = &value
		}
	}

	if err := alertdb.QueryRow(ctx, `
		SELECT COUNT(*)
		FROM watch_subscriptions
		WHERE channel_token = $1
	`, token).Scan(&status.SubscriberCount); err != nil {
		return nil, err
	}

	return status, nil
}

func normalizeAlertState(value string) AlertState {
	switch AlertState(strings.TrimSpace(strings.ToLower(value))) {
	case AlertStateEnabling:
		return AlertStateEnabling
	case AlertStateEnabled:
		return AlertStateEnabled
	default:
		return AlertStateInactive
	}
}

func listSubscriptions(ctx context.Context, token string) ([]storedSubscription, error) {
	rows, err := alertdb.Query(ctx, `
		SELECT endpoint, p256dh, auth
		FROM watch_subscriptions
		WHERE channel_token = $1
	`, token)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var subscriptions []storedSubscription
	for rows.Next() {
		var subscription storedSubscription
		if err := rows.Scan(&subscription.Endpoint, &subscription.P256dh, &subscription.Auth); err != nil {
			return nil, err
		}
		subscriptions = append(subscriptions, subscription)
	}
	return subscriptions, rows.Err()
}

func deleteSubscription(ctx context.Context, token, endpoint string) error {
	_, err := alertdb.Exec(ctx, `
		DELETE FROM watch_subscriptions
		WHERE channel_token = $1 AND endpoint = $2
	`, token, endpoint)
	return err
}

func sendChannelNotifications(token string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	keys, err := getVAPIDKeys()
	if err != nil {
		logError("push config unavailable", "token", token, "err", err)
		return
	}

	subscriptions, err := listSubscriptions(ctx, token)
	if err != nil {
		logError("list push subscriptions failed", "token", token, "err", err)
		return
	}
	if len(subscriptions) == 0 {
		return
	}

	payload, err := json.Marshal(map[string]any{
		"title": "VEIL alarm activated",
		"body":  "Open VEIL to see the latest location.",
		"url":   fmt.Sprintf("/watch/%s", token),
		"tag":   fmt.Sprintf("veil-alert-%s", token),
	})
	if err != nil {
		logError("marshal push payload failed", "token", token, "err", err)
		return
	}

	for _, subscription := range subscriptions {
		resp, err := webpush.SendNotification(payload, &webpush.Subscription{
			Endpoint: subscription.Endpoint,
			Keys: webpush.Keys{
				P256dh: subscription.P256dh,
				Auth:   subscription.Auth,
			},
		}, &webpush.Options{
			Subscriber:      "mailto:alerts@veil.local",
			VAPIDPublicKey:  keys.PublicKey,
			VAPIDPrivateKey: keys.PrivateKey,
			TTL:             60,
		})
		if err != nil {
			logError("push send failed", "token", token, "endpoint", subscription.Endpoint, "err", err)
			continue
		}

		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()

		if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
			_ = deleteSubscription(ctx, token, subscription.Endpoint)
		}
	}
}

func getVAPIDKeys() (vapidKeys, error) {
	vapidOnce.Do(func() {
		publicKey := strings.TrimSpace(os.Getenv("VEIL_PUSH_VAPID_PUBLIC_KEY"))
		privateKey := strings.TrimSpace(os.Getenv("VEIL_PUSH_VAPID_PRIVATE_KEY"))
		publicKeyFromFile := false
		privateKeyFromFile := false
		if publicKey == "" {
			publicKey = readUserConfigText("push_vapid_public_key")
			publicKeyFromFile = publicKey != ""
		}
		if privateKey == "" {
			privateKey = readUserConfigText("push_vapid_private_key")
			privateKeyFromFile = privateKey != ""
		}
		if publicKey != "" && privateKey != "" {
			normalized, swapped, err := normalizeVAPIDKeys(publicKey, privateKey)
			if err != nil {
				vapidErr = err
				return
			}
			vapidCfg = normalized
			if swapped {
				if publicKeyFromFile {
					if err := writeUserConfigText("push_vapid_public_key", normalized.PublicKey); err != nil {
						logError("repair vapid public key failed", "err", err)
					}
				}
				if privateKeyFromFile {
					if err := writeUserConfigText("push_vapid_private_key", normalized.PrivateKey); err != nil {
						logError("repair vapid private key failed", "err", err)
					}
				}
			}
			return
		}

		generatedPrivate, generatedPublic, err := webpush.GenerateVAPIDKeys()
		if err != nil {
			vapidErr = err
			return
		}
		vapidCfg = vapidKeys{PublicKey: generatedPublic, PrivateKey: generatedPrivate}

		if err := writeUserConfigText("push_vapid_public_key", generatedPublic); err != nil {
			logError("persist vapid public key failed", "err", err)
		}
		if err := writeUserConfigText("push_vapid_private_key", generatedPrivate); err != nil {
			logError("persist vapid private key failed", "err", err)
		}
	})

	return vapidCfg, vapidErr
}

func normalizeVAPIDKeys(publicKey, privateKey string) (vapidKeys, bool, error) {
	if isVAPIDPublicKey(publicKey) && isVAPIDPrivateKey(privateKey) {
		return vapidKeys{PublicKey: publicKey, PrivateKey: privateKey}, false, nil
	}
	if isVAPIDPublicKey(privateKey) && isVAPIDPrivateKey(publicKey) {
		return vapidKeys{PublicKey: privateKey, PrivateKey: publicKey}, true, nil
	}
	return vapidKeys{}, false, fmt.Errorf("invalid vapid key pair")
}

func isVAPIDPublicKey(value string) bool {
	decoded, err := decodeBase64URL(value)
	if err != nil {
		return false
	}
	return len(decoded) == 65 && decoded[0] == 0x04
}

func isVAPIDPrivateKey(value string) bool {
	decoded, err := decodeBase64URL(value)
	if err != nil {
		return false
	}
	return len(decoded) == 32
}

func decodeBase64URL(value string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(strings.TrimSpace(value))
}

func userConfigDir() string {
	currentUser, err := user.Current()
	if err != nil || currentUser.HomeDir == "" {
		return ""
	}
	return filepath.Join(currentUser.HomeDir, ".config", "veil")
}

func readUserConfigText(name string) string {
	dir := userConfigDir()
	if dir == "" {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func writeUserConfigText(name, value string) error {
	dir := userConfigDir()
	if dir == "" {
		return fmt.Errorf("resolve config dir")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, name), []byte(strings.TrimSpace(value)), 0o600)
}
