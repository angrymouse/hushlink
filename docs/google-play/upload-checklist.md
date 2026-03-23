# Google Play Upload Checklist

## Release File

- Source the Android release env file.
- Build the signed bundle with `npm run bundle:android`.
- Upload [app-release.aab](/home/nik/veil/apps/android/android/app/build/outputs/bundle/release/app-release.aab) in the Play Console release flow.

## Main Store Listing

- App name: use [metadata/app-name.txt](/home/nik/veil/docs/google-play/metadata/app-name.txt)
- Short description: use [metadata/short-description.txt](/home/nik/veil/docs/google-play/metadata/short-description.txt)
- Full description: use [metadata/full-description.txt](/home/nik/veil/docs/google-play/metadata/full-description.txt)
- App icon: upload [assets/play-icon-512.png](/home/nik/veil/docs/google-play/assets/play-icon-512.png)
- Feature graphic: upload [assets/feature-graphic.png](/home/nik/veil/docs/google-play/assets/feature-graphic.png)
- Phone screenshots: upload the files in [screenshots/phone](/home/nik/veil/docs/google-play/screenshots/phone)
- Website: `https://hushlink.tech`
- Privacy policy: `https://hushlink.tech/privacy`
- Support URL: `https://hushlink.tech/support`
- Support email: add the inbox you want visible in Play Console

## Suggested Screenshot Order

1. [01-welcome.png](/home/nik/veil/docs/google-play/screenshots/phone/01-welcome.png)
2. [06-armed.png](/home/nik/veil/docs/google-play/screenshots/phone/06-armed.png)
3. [04-share.png](/home/nik/veil/docs/google-play/screenshots/phone/04-share.png)
4. [03-phrases.png](/home/nik/veil/docs/google-play/screenshots/phone/03-phrases.png)
5. [05-configure.png](/home/nik/veil/docs/google-play/screenshots/phone/05-configure.png)
6. [07-settings.png](/home/nik/veil/docs/google-play/screenshots/phone/07-settings.png)
7. [02-privacy.png](/home/nik/veil/docs/google-play/screenshots/phone/02-privacy.png)

## Console Tasks

- Complete `App content`
- Complete `Data safety`
- Complete `Content rating`
- Set `Ads` to the correct value
- Add your support email and website in developer contact details
- Confirm the app category you want to publish under

## Final Pre-Submit Checks

- Confirm `https://hushlink.tech/privacy` is live and readable without login
- Confirm the uploaded AAB is the latest signed release
- Confirm the screenshots and descriptions match the current app behavior
- Add release notes using [metadata/whats-new.txt](/home/nik/veil/docs/google-play/metadata/whats-new.txt)
