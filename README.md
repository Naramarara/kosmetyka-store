# Test Storefront

## Run on a PC

Use Node.js 24 or later. From the project directory, run `node server.mjs` and open the [storefront](http://127.0.0.1:4173/). No dependency installation is required.

On first launch, the server creates a local SQLite database and writes the owner account credentials to `data/owner-access.txt`. Open the owner dashboard from the footer and sign in with those credentials. Products, accounts, orders, and rewards are saved between restarts.

The store includes demo products and delivery branches. In test mode, the registration verification code appears on screen. On the test payment screen, you can confirm or cancel the payment without moving real money.

## Test on a Phone

Connect your phone and PC to the same local network. Stop the running server, then restart it in PowerShell.

```powershell
$env:STORE_HOST = '0.0.0.0'
node server.mjs
```

On your phone, open `http://PC-IP-ADDRESS:4173/` and replace `PC-IP-ADDRESS` with the PC’s local IPv4 address. Use this mode on a trusted local network. By default, the server is accessible only from the PC.

## Run the Automated Test

Run `node --test`. The test uses a separate temporary database and covers registration, product management, stock reservations, test payments, rewards, refunds, and free Kyiv courier delivery starting with the third order.
