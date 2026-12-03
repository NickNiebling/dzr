# Test af browserbaseret OBS-onboarding

[Repository-opsætning](../README.md#obs-streaming) · [Streamingarkitektur](architecture/streaming.md)

`/streaming_add` giver Club Members en personlig OBS-nøgle ved tilmelding og et link til installationsguiden. Eksisterende medlemmer kan genåbne guiden med deres nuværende nøgle. Guiden er offentlig, og medlemmer kopierer nøglen direkte fra Discord til OBS. Forbindelsestesten er valgfri.

## Automatiske kontroller

Brug Node 22 og installér afhængigheder med `npm ci` i roden og `npm ci --ignore-scripts` i `apps/bot`. Kør fra roden:

```sh
npm run test:streaming-setup
npm --prefix apps/bot test
npm test
npx tsc --noEmit
```

Browserregressionen starter selv et isoleret Next.js-website på port 3100 med demo-Firebase-konfiguration, lokal Lua-fil og mockede filhandles. Brug et checkout uden `.env`-filer:

```sh
npm ci --prefix scripts/architecture
node scripts/architecture/node_modules/playwright-core/cli.js install --with-deps chromium
npm run test:streaming-setup:browser
```

`CHROME_BIN` kan vælge en installeret Chromium. Browserkontrollen bruger ingen rigtig Discord-app eller OBS. Lua-transporttesten kræver LuaJIT, libcurl og OpenSSL; mangler LuaJIT, rapporteres den som sprunget over. Rapportér faktiske resultater, og skeln automatiske kontroller fra native OBS-/Discord-tests.

## Kort manuel smoke test

- Opret en registrering med `/streaming_add` på testserveren, og kontrollér, at nøglen kun vises i det private svar. Kontrollér, at nøglen stadig virker efter genåbning af guiden og dobbelt indsendelse af tilmeldingsformularen. Kontrollér også, at kommandoen afvises uden Club Member-rollen.
- Vælg **Redigér kanaler og få ny nøgle** som tilmeldt medlem, og kontrollér, at de gemte kanaler er udfyldt. Gem formularen, kontrollér at den gamle nøgle afvises, og indsæt den nye nøgle i OBS.
- Følg guiden på Windows, macOS eller Linux. Klik på “Gem DZR-script”, og kontrollér det foreslåede filnavn, browserens overskrivningsbekræftelse og guidens feedback ved annullering eller fejl. Prøv også “Download DZR-script” og bekræftelse efter flytning til en fast placering. Kontrollér også mobilvisningen.
- Hvis scriptet allerede er indlæst, så markér det i OBS, og brug knappen ved siden af **+**, der er markeret i guiden. Kontrollér, at scriptet forsvinder fra listen, og at filen bliver liggende på computeren.
- Indlæs Lua i OBS, og kopiér din personlige nøgle fra Discord til “DZR key”. Kontrollér, at OBS kun viser “DZR key” og “Test forbindelse”, og at scriptet ignorerer en tidligere gemt endpointindstilling. Klik eventuelt på “Test forbindelse” i OBS og derefter på “Kontrollér OBS-forbindelse” i Discord. Et nyt signal vises uden offentlig annonce. Guiden kan også afsluttes uden test. Et signal fra OBS bekræfter forbindelsen.
- En valgfri offentlig teststream skal bruge den eksisterende verifikation og testkanal. Notér OS, browser, OBS-version og det faktisk afprøvede; browserillustrationer og automatiske tests dokumenterer ikke native OBS-adfærd.

## Valgfri isoleret testbot

Brug en separat Discord-testapp og testserver, en Club Member-testrolle samt private streaming- og IT-kanaler. Giv botten adgang til at se/skrive, embedde links og læse historik. Den eksisterende runner bruger kun streamingfunktionerne og registrerer guild-kommandoer; start ikke `bot.js` mod testdatabasen. Der behøves ingen ekstra Render-service.

Start Firestore-emulatoren med Java og Firebase CLI i en terminal fra roden:

```sh
firebase emulators:start --only firestore --project demo-dzr-streaming
```

Åbn midlertidig HTTPS-adgang til websiteport 3000 og botport 3001. Emulatoren forbliver lokal. Opret den Git-ignorerede `apps/bot/.env.streaming.local`:

```dotenv
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
STREAMING_TEST_BOT_TOKEN=TESTAPPENS_TOKEN
STREAMING_TEST_CLIENT_ID=TESTAPPENS_APPLICATION_ID
STREAMING_TEST_GUILD_ID=TESTSERVERENS_ID
STREAMING_TEST_CLUB_ROLE_ID=TESTROLLENS_ID
STREAMING_TEST_CHANNEL_ID=TESTKANALENS_ID
STREAMING_TEST_IT_CHANNEL_ID=TEST_IT_KANALENS_ID
STREAMING_TEST_SETUP_URL=https://WEBSITE-HTTPS-ADRESSE/streaming/setup
```

Tilføj `YOUTUBE_API_KEY` for at teste YouTube og `TWITCH_CLIENT_ID` og `TWITCH_CLIENT_SECRET` for at teste Twitch. Kør `npm run dev:streaming` fra `apps/bot` i en anden terminal. Runneren kontrollerer testappens destinationer, afviser produktionsserveren og produktionsguidens adresse og skriver medlemsrollen i emulatoren. `STREAMING_TEST_SETUP_URL` gælder for testrunneren.

Website-layoutet læser også Firestore. Start derfor websitet med demo-konfiguration og emulator frem for produktionscredentials. Følgende genererer en lokal testnøgle i hukommelsen; ret `botOrigin`, og kør fra roden i en tredje terminal:

```sh
node <<'NODE'
const { generateKeyPairSync, randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const botOrigin = 'https://BOT-HTTPS-ADRESSE'
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const allowed = ['PATH', 'SystemRoot', 'COMSPEC', 'TMPDIR', 'TMP', 'TEMP',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'NODE_EXTRA_CA_CERTS']
const testEnv = Object.fromEntries(Object.entries(process.env)
  .filter(([name]) => allowed.includes(name)))
Object.assign(testEnv, {
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  FIREBASE_PROJECT_ID: 'demo-dzr-streaming',
  FIREBASE_CLIENT_EMAIL: 'local-test@demo-dzr-streaming.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: privateKey,
  FIREBASE_STORAGE_BUCKET: 'demo-dzr-streaming.appspot.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-dzr-streaming',
  NEXT_PUBLIC_FIREBASE_API_KEY: 'AIzaSy' + '0'.repeat(33),
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'demo-dzr-streaming.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'demo-dzr-streaming.appspot.com',
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
  NEXT_PUBLIC_FIREBASE_APP_ID: '1:1234567890:web:demo-streaming',
  NEXTAUTH_SECRET: randomBytes(32).toString('hex'),
  NEXTAUTH_URL: 'http://localhost:3000',
  STREAMING_PUBLIC_URL: botOrigin,
})
const child = spawn(process.execPath,
  ['node_modules/next/dist/bin/next', 'dev', '--webpack'],
  { env: testEnv, stdio: 'inherit' })
child.on('exit', code => { process.exitCode = code || 0 })
NODE
```

Kør `/streaming_add` på testserveren, og åbn `/streaming/setup` fra det private svar. Til testen bruges en lokal kopi af Lua, hvor callbackadressen i kildekoden peger på testbotten. Den distribuerede fil peger på produktionsbotten. Lua-transporttesten bruger samme princip med en midlertidig testkopi. Kopiér testnøglen direkte fra Discord til OBS. En separat website-preview kan også bruges med egen test-Firebase-konfiguration og `STREAMING_PUBLIC_URL` sat til testbottens downloadadresse.
