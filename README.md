# ZAYO — Personal Finance Intelligence

Mobile-first personal finance app for Kenya: M-PESA SMS parsing, budgets, goals, bills, net worth and a Markets section.

## Files
- `index.html` — the whole app
- `firebase-config.js` — Firebase web config (project `zayo---personal-finance`). Set it to `null` for local-only mode.
- `capacitor.js` — native bridge used by the Android (Capacitor) build

## Hosting
- **GitHub Pages:** served from the `main` branch root.
- **Firebase Hosting:** `firebase login` → `firebase init hosting` (public dir `.`) → `firebase deploy`, giving `https://zayo---personal-finance.web.app`.

## Data
Signed-in users' data is stored in Firestore under `users/{uid}/...`; the security rules only let each user read and write their own path.
