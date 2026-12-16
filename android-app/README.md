# Bloodink app for Android

A small Android app with a Home screen widget. Tapping the app or the widget opens
https://tee818.github.io/Bloodink/ inside Chrome (as a trusted web activity, or a Chrome tab),
so it uses the same chats and memories as Bloodink in Chrome. It stores nothing itself.

The workflow `.github/workflows/bloodink-app.yml` builds it on the `bloodink-app` branch and
attaches `Bloodink.apk` to a release.

Since 1.1 the widget can show his newest reach-out message. Bloodink's settings have a
"Connect the Home screen widget" button that hands the app only the Firebase project, API key
and sync id (never the OpenRouter or Featherless keys). The widget reads the outbox and the
"Show his words" choice with those, read only, and shows his message for 12 hours after he sends it.
