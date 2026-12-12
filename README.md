# Matrice di Eisenhower

Una piccola applicazione web per organizzare promemoria secondo la matrice di Eisenhower.

## Avvio

Serve PHP 8.1+ (con estensioni `openssl` e `mbstring`) e HTTPS (o `localhost`).
L'app crea `api/data/sessions` con permessi `0700` nella directory già usata
per i dati. Il server deve impedire ogni accesso web a `api/data`: su Apache
deve essere abilitato `.htaccess` (creato dall'app); su altri server occorre
configurare il divieto equivalente. Verificare che un accesso diretto ai file
in `api/data` venga rifiutato prima di usare l'app. I permessi isolano utenti
di sistema diversi, non altre applicazioni eseguite con lo stesso utente.
La directory deve essere persistente e accessibile a tutti i processi PHP
dell'app. Se non è disponibile o non è privata, l'API restituisce un errore
invece di usare lo storage condiviso delle sessioni.

```sh
php -S localhost:8000 router.php
```

Poi apri `http://localhost:8000`.
Il router è necessario perché il server di sviluppo PHP non applica `.htaccess`.

## Accesso con passkey

- L'accesso e la registrazione avvengono solo tramite passkey (WebAuthn), senza password.
- I promemoria sono cifrati nel browser (AES-GCM) con una chiave derivata dalla passkey tramite l'estensione WebAuthn PRF; il server salva solo dati cifrati.
- Se la passkey non supporta PRF, registrazione e accesso vengono rifiutati.
- Se perdi la passkey, i promemoria non sono recuperabili.
- Alla prima registrazione i promemoria salvati in precedenza in `localStorage` vengono importati.
- Dopo il login la sessione dura al massimo 30 giorni, senza rinnovo automatico
  al ritorno o allo sblocco. Il server riconosce l'utente, ma per decifrare i
  promemoria è comunque necessaria una nuova conferma con la stessa passkey.
  Le sessioni della versione precedente non vengono ripristinate: occorre accedere
  nuovamente una volta dopo l'aggiornamento.
- Il cookie è limitato al percorso dell'API, host-only, HttpOnly e SameSite=Strict;
  su HTTPS è anche Secure. Il server deve esporre correttamente `HTTPS` a PHP:
  dietro un proxy fidato configurare il server, senza affidarsi a header inoltrati
  direttamente dal client. Verificare su Aruba che la directory privata e la
  configurazione PHP siano effettivamente disponibili e protette.
- Il logout invalida la sessione server. Se il server non è raggiungibile o le
  modifiche non sono state salvate, l'app segnala l'errore e non conferma il logout.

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

## Test

Esegui `node --test tests/*.test.js` con Node.js e PHP disponibili.

## Licenza

Questo progetto è distribuito con licenza MIT: puoi vedere, usare, modificare e ridistribuire il codice, anche per scopi commerciali, a condizione di mantenere l'attribuzione all'autore, Dario Antonacci (https://darioantonacci.it), includendo l'avviso di copyright e il testo della licenza in ogni copia o porzione sostanziale del software. Il testo completo è nel file [LICENSE](LICENSE).
