# Play Console Answer Sheet

These are the recommended Play Console answers for the current Hush Link Android app and official service.

## Main Store Listing

- App name: use [metadata/app-name.txt](/home/nik/veil/docs/google-play/metadata/app-name.txt)
- Short description: use [metadata/short-description.txt](/home/nik/veil/docs/google-play/metadata/short-description.txt)
- Full description: use [metadata/full-description.txt](/home/nik/veil/docs/google-play/metadata/full-description.txt)
- Privacy policy URL: `https://hushlink.tech/privacy`
- Support URL: `https://hushlink.tech/support`

## App Access

- Does the app require special access instructions for review: `No`
- Reviewer note:
  `No login, account, invite code, or external approval is required. Reviewers can install the app, create phrases locally, open Settings, and arm/disarm the app directly.`

## Ads

- Contains ads: `No`

## App Content

- Target audience:
  Recommended: `18 and over`
  Conservative reason: the app uses sensitive permissions, background armed mode, and live location sharing.
- Primarily child-directed: `No`
- News app: `No`
- Government app: `No`
- Financial features / loans / crypto exchange: `No`
- Health / medical features: `No`

## Data Safety

- Does the app collect or share required user data types: `Yes`
- Is all collected data encrypted in transit: `Yes`
- Does the app provide a way for users to request deletion of their data: `Yes`
  Evidence:
  - In-app `Settings → Destroy All Data`
  - Public help page: `https://hushlink.tech/support`

### Recommended Data Types

1. `Audio files`
   - Collected: `Yes`
   - Shared: `No`
   - Processed ephemerally: `Yes`
   - Required: `Yes`
   - Purpose: `App functionality`
   - Notes:
     Microphone audio is transmitted for live phrase detection while the app is armed. The official service is designed not to keep recordings as part of normal operation.

2. `Precise location`
   - Collected: `Yes`
   - Shared: `No`
   - Processed ephemerally: `No`
   - Required: `No`
   - Purpose: `App functionality`
   - Notes:
     Location sharing is optional and only used when enabled for alerts/live sharing.

3. `Device or other IDs`
   - Collected: `Yes`
   - Shared: `No`
   - Required: `Yes`
   - Purpose: `App functionality`
   - Notes:
     The app generates and uses watcher-channel identifiers so the linked watcher page and alert flow work.

## Content Rating

Expected outcome: a low rating.

Recommended direction for the questionnaire:
- Violence: `No`
- Sexual content: `No`
- Profanity: `No`
- Drugs / alcohol / tobacco: `No`
- Gambling: `No`
- Hate / discrimination: `No`
- Horror / disturbing content: `No`
- User-to-user public interaction: `No`
- Public user-generated content feed: `No`

Private watcher links and optional location sharing are core app functionality, but the app does not include public social feeds, open chat, or public content publishing.

## Helpful URLs

- Privacy policy: `https://hushlink.tech/privacy`
- Support: `https://hushlink.tech/support`
- Listing assets index: [README.md](/home/nik/veil/docs/google-play/README.md)
