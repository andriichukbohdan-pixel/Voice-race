# Voice Race — ГОЛОС НА ГАЗ!

Browser-based party racing game. Guests join from a QR code in their phone browser; no app installation or account required.

## Run locally
```bash
npm install
npm start
```
Open http://localhost:3000 on the host computer. For microphone access on phones, use HTTPS (for example, the deployed Render URL).

## How to play
- Open the main URL on the projector/host screen. It creates a room and displays a QR code.
- Guests scan the QR code, enter a name and allow microphone access.
- Team mode: the host starts the race; louder sound advances the player's car.
- Solo mode: guests take a 10-second voice challenge; scores appear in the leaderboard.

## Notes
The current version stores rooms and leaderboard entries in server memory. They reset when the service restarts. Use a persistent database for long-term records.
