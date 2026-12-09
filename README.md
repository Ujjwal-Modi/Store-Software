# Barcode Stock Register: setup guide

A website that records stock **IN** and stock **OUT** when you scan a barcode, and keeps the stock balance up to date on every screen.

- **Website:** Next.js, hosted on **Vercel**
- **Database and logins:** **Supabase** (Postgres)
- **Scanning:** USB or Bluetooth barcode scanners, or the camera on a phone or laptop

Setup takes about 20–30 minutes. You don't need to install anything on your computer, because everything is done in the browser.

---

## Step 1: Create the database (Supabase)

1. Go to **https://supabase.com** and sign up. Signing in with GitHub is easiest.
2. Click **New project**.
   - **Name:** `stock-register`
   - **Database password:** create a strong one and save it somewhere safe.
   - **Region:** **Mumbai (ap-south-1)**. This is the closest region to UP, so the site will be fastest.
3. Wait about 2 minutes for the project to start.

## Step 2: Create the tables

1. In Supabase, open **SQL Editor** in the left menu and click **New query**.
2. Open `supabase/schema.sql` from this folder, copy all of it, and paste it in.
3. Click **Run**. You should see "Success. No rows returned."

This creates:

| Table / view | What it holds |
|---|---|
| `items` | One row per barcode: name, unit, category, low-stock level |
| `movements` | Every IN / OUT entry: qty, party, vehicle, challan, batch, remarks, who and when |
| `profiles` | One row per staff login, with role `staff` or `admin` |
| `stock_balance` | The live stock of each item (calculated, never typed in) |

It also adds the following safety rules:
- Stock can never go below zero. The database itself refuses the entry, even if two people scan at the same moment.
- Only logged-in staff can see or enter data.
- Only an **admin** can delete entries or edit items.

## Step 3: Create the staff logins

1. Go to **Authentication → Sign In / Providers**. Turn **OFF** "Allow new users to sign up". This means only you can create accounts.
2. Go to **Authentication → Users**, click **Add user**, then **Create new user**.
   - Enter the email and a password.
   - Tick **Auto Confirm User**.
   - Repeat for each gate or godown person.
3. Make yourself admin. In **SQL Editor**, run the following, changing the email to yours:
   ```sql
   update public.profiles set role = 'admin'
   where id = (select id from auth.users where email = 'you@teakay.biz');
   ```
4. *(Optional)* Show real names in the log instead of emails. Open **Table Editor → profiles** and edit `full_name` for each person.

## Step 4: Copy your two keys

In Supabase, go to **Project Settings → API**. The **Connect** button at the top also shows them. Copy:
- **Project URL**, which looks like `https://abcdxyz.supabase.co`
- **anon / publishable key**, which is a long string

The anon key is safe to use in a website because the security rules from Step 2 protect the data. **Never** use the `service_role` / secret key in the website.

## Step 5: Put the code on GitHub

1. Sign in at **https://github.com** and click **New repository**. Name it `stock-register` and keep it **Private**. Click **Create**.
2. On the new repository page, click **uploading an existing file**.
3. Drag in **all files and folders** from this project, including `app`, `components`, `lib`, `supabase`, `package.json` and the rest.
4. Click **Commit changes**.

## Step 6: Deploy on Vercel

1. Go to **https://vercel.com** and sign in with GitHub.
2. Click **Add New → Project** and **Import** the `stock-register` repository.
3. Before you deploy, open **Environment Variables** and add these two:

   | Name | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | your Project URL |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | your anon / publishable key |

4. Click **Deploy**. In about a minute you get a link like `stock-register.vercel.app`.
5. Open the link, sign in, and scan your first item in **Stock IN** mode.

**Your own domain (optional):** in Vercel, go to **Project → Settings → Domains** and add, for example, `stock.teakay.co.in`. Then add the DNS record that Vercel shows you at your domain provider (Hostinger).

---

## Using it

- **Barcode scanner (USB or Bluetooth):** click the barcode box and scan. The scanner types the number and presses Enter.
- **Phone or laptop camera:** tap **Scan with camera** and allow camera access. The camera needs HTTPS, which Vercel provides automatically.
- **New barcode:** the first time a code comes **IN**, you enter its name, unit and category once.
- **Stock OUT:** the app refuses to send out more than is in stock.
- **Download CSV:** gives the full stock list or the full movement history, which you can open in Excel.
- **Mistake?** An admin can remove an entry from the movement log, and the stock recalculates.

## Making changes later

Edit a file on GitHub and commit. Vercel redeploys automatically within about a minute.

## Running on your own computer (optional, for developers)

```bash
npm install
cp .env.example .env.local      # then paste your two keys into .env.local
npm run dev                     # open http://localhost:3000
```

## Backups

Supabase's free plan doesn't include downloadable backups. To keep your own copy, download both CSVs once a week. You can also upgrade Supabase to the Pro plan for daily automatic backups.

## Files

```
app/page.js               login check → register screen
app/layout.js, globals.css
components/Login.js       sign-in screen
components/Register.js    main screen: mode, scan box, stock table, log, CSV
components/EntryForm.js   IN / OUT entry slip
components/CameraScanner.js  live camera scanning (html5-qrcode)
lib/supabase.js           database connection
lib/format.js             number/date format, CSV download
supabase/schema.sql       run once in Supabase SQL Editor
```
