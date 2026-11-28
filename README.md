# Rove — local group ride map

Rove is a small, local-first browser prototype for planning a group bike ride. It includes a sample ride room, route stops, rest points, shared ideas, rider markers, and browser geolocation.

The home dashboard has shortcuts to create a room, join with an invite code, reopen saved rooms, and navigate the current ride. Room setup asks for a start, optional route stops, destination, and return point (return to start is on by default). The creator is the room leader and can promote riders to co-leader from the Riders tab. Leaders and co-leaders can edit the route. Ride maps open around Kerala, India. Google Maps is used when its key is configured; an interactive OpenStreetMap fallback keeps the ride map available if Google Maps credentials are missing or fail to load.

## Run locally

From this folder, start a local web server:

```powershell
python -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000). Ride rooms are stored in this browser. Open the same room in another tab to see local changes update between tabs. The sample room includes example riders.

## Connect Google Maps and Firebase

1. Edit the existing local `config.js`; if it is missing, copy `config.example.js` first.
2. Add the Google key to `googleMapsApiKey`; copy the Firebase web app's `apiKey`, `authDomain`, `databaseURL`, `projectId`, and `appId` into the matching `firebase` fields in `config.js`.
3. In Firebase, enable Anonymous Authentication and create a Realtime Database.
4. Publish the rules in `database.rules.json` in the Realtime Database Rules tab. Existing rooms created before leader roles were added should be recreated to initialize a leader UID.
5. Enable Maps JavaScript API, Places API (New), Routes API, and Geocoding API in Google Cloud. The app asks for browser location to center the map and reverse-geocodes it to show a nearby city; this does not share your location with riders until you press **Share my location**.
6. Restrict the Maps key to website referrers, starting with `http://localhost:8000/*`, and to only those four APIs. For Firebase Hosting, allow `https://<project-id>.web.app/*` too.
7. Add `localhost` and your hosting domain to Firebase Authentication's authorized domains.

To make invite links reachable by riders outside your computer, install Firebase CLI, sign in, then run `firebase deploy --project <project-id> --only hosting,database`. The app needs an HTTPS host for microphone and location permissions on other devices. `config.js` is ignored by Git, but Firebase Hosting serves it to browsers; it must contain only web client configuration, and the Google Maps key must be referrer and API restricted.

Google Maps Platform may require billing. Without a Maps key, route points can be placed by tapping the interactive fallback map; **Navigate** can open the ordered route in Google Maps on the device. Bike routing can miss cycle paths, so riders should check the route before leaving. See [Google Maps setup](https://developers.google.com/maps/documentation/javascript/get-api-key), [Firebase web setup](https://firebase.google.com/docs/web/setup), and [Realtime Database rules](https://firebase.google.com/docs/database/security).

## Realtime rooms and walkie-talkie

Firebase rooms sync ride plans and rider presence across clients. Each rider must tap **Share my location** and allow browser location access; their live position then appears on the shared Google map and rider list while they move. Location sharing stops when the rider turns it off or leaves the room. The walkie-talkie uses browser WebRTC peer-to-peer audio with Firebase signaling. Some mobile networks need a TURN relay; reliable relay voice requires short-lived TURN credentials from a backend service.

## Deploy on GitHub Pages

The workflow in `.github/workflows/pages.yml` publishes the site whenever code is pushed to `main`. It creates `config.js` during deployment from GitHub Actions secrets; credentials are not committed to the repository.

Add these repository secrets under **Settings → Secrets and variables → Actions**:

- `GOOGLE_MAPS_API_KEY`
- `FIREBASE_API_KEY`
- `FIREBASE_AUTH_DOMAIN`
- `FIREBASE_DATABASE_URL`
- `FIREBASE_PROJECT_ID`
- `FIREBASE_APP_ID`

After the first push, open **Settings → Pages** and set the build source to **GitHub Actions** if GitHub has not enabled it automatically. Add the resulting `https://<owner>.github.io/<repository>/` URL to the Google Maps key's website referrers and Firebase Authentication's authorized domains. Then rerun the Pages workflow so the app loads the configured services.

Do not put TURN usernames or passwords in these public-page secrets: the app's browser configuration is delivered to every visitor. Reliable relay voice needs short-lived TURN credentials from a backend service; without them, peer audio may fail on some mobile networks.

