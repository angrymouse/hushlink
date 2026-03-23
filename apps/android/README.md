# Android Shell

This workspace wraps the deployed web app in a Capacitor Android shell.

Current behavior:
- Loads `https://hushlink.tech` inside Capacitor.
- Includes microphone, wake-lock, notification, and foreground-service permissions.
- Enables Android PiP on the main activity.

Important limitation:
- This is only a native shell.
- True background microphone capture still needs a native Android foreground service and capture path.
- The current web stack inside a WebView is still subject to activity/background lifecycle limits.

Useful commands:
- `npm run sync:android`
- `npm run build:android`
