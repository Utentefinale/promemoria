# Matrice di Eisenhower

Una piccola applicazione web per organizzare promemoria secondo la matrice di Eisenhower.

## Avvio

Serve PHP 8.1+ (con estensione `openssl`) e HTTPS (o `localhost`):

```sh
php -S localhost:8000
```

Poi apri `http://localhost:8000`.

## Accesso con passkey

- L'accesso e la registrazione avvengono solo tramite passkey (WebAuthn), senza password.
- I promemoria sono cifrati nel browser (AES-GCM) con una chiave derivata dalla passkey tramite l'estensione WebAuthn PRF; il server salva solo dati cifrati.
- Se la passkey non supporta PRF, registrazione e accesso vengono rifiutati.
- Se perdi la passkey, i promemoria non sono recuperabili.
- Alla prima registrazione i promemoria salvati in precedenza in `localStorage` vengono importati.

## Uso

- Inserisci un promemoria in uno dei quattro campi e premi Invio.
- Trascina un promemoria tra i quadranti per modificarne la priorità.
- Clicca sul cerchio per segnare un elemento come completato.
- Clicca su `×` per eliminarlo.

I promemoria cifrati sono salvati sul server in `api/data/` (file JSON, non versionati e non accessibili via web).

## Struttura del progetto

- `index.html`: struttura della pagina.
- `styles.css`: stile e layout responsive.
- `script.js`: logica dell'applicazione e persistenza dei promemoria.

- `auth.js`: passkey, derivazione della chiave e cifratura lato client.
- `api/`: API PHP (`index.php`, `lib.php`) per autenticazione WebAuthn e salvataggio JSON.
