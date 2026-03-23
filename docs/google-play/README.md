# Google Play Listing Pack

Prepared assets for the Android listing live here.

## Copy

- App name: [metadata/app-name.txt](/home/nik/veil/docs/google-play/metadata/app-name.txt)
- Short description: [metadata/short-description.txt](/home/nik/veil/docs/google-play/metadata/short-description.txt)
- Full description: [metadata/full-description.txt](/home/nik/veil/docs/google-play/metadata/full-description.txt)
- Release notes: [metadata/whats-new.txt](/home/nik/veil/docs/google-play/metadata/whats-new.txt)

## Graphics

- Play icon `512x512`: [assets/play-icon-512.png](/home/nik/veil/docs/google-play/assets/play-icon-512.png)
- Feature graphic `1024x500`: [assets/feature-graphic.png](/home/nik/veil/docs/google-play/assets/feature-graphic.png)

## Phone Screenshots

- [screenshots/phone/01-welcome.png](/home/nik/veil/docs/google-play/screenshots/phone/01-welcome.png)
- [screenshots/phone/02-privacy.png](/home/nik/veil/docs/google-play/screenshots/phone/02-privacy.png)
- [screenshots/phone/03-phrases.png](/home/nik/veil/docs/google-play/screenshots/phone/03-phrases.png)
- [screenshots/phone/04-share.png](/home/nik/veil/docs/google-play/screenshots/phone/04-share.png)
- [screenshots/phone/05-configure.png](/home/nik/veil/docs/google-play/screenshots/phone/05-configure.png)
- [screenshots/phone/06-armed.png](/home/nik/veil/docs/google-play/screenshots/phone/06-armed.png)
- [screenshots/phone/07-settings.png](/home/nik/veil/docs/google-play/screenshots/phone/07-settings.png)

All screenshots are portrait `1080x2340`.

## Store Details

- Package name: `tech.hushlink.app`
- Website: `https://hushlink.tech`
- Privacy policy: `https://hushlink.tech/privacy`
- Support: `https://hushlink.tech/support`
- Release bundle: [app-release.aab](/home/nik/veil/apps/android/android/app/build/outputs/bundle/release/app-release.aab)

## Recommended Screenshot Order

1. `01-welcome.png`
2. `06-armed.png`
3. `04-share.png`
4. `03-phrases.png`
5. `05-configure.png`
6. `07-settings.png`
7. `02-privacy.png`

## Build

```bash
set -a
source apps/android/.env
set +a
npm run bundle:android
```

## Upload Checklist

Use [upload-checklist.md](/home/nik/veil/docs/google-play/upload-checklist.md).
