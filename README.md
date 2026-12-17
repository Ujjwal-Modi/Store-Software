# Teakay Stock Register: setup guide

A website that records stock **IN** and stock **OUT** when you scan a barcode. The stock balance updates live on every screen.

| Part | Service | Cost to start |
|---|---|---|
| Website | **Vercel** | Free (Hobby plan) |
| Database and logins | **Supabase** | Free plan |
| Code storage | **GitHub** | Free |

Setup takes about 30 minutes. Follow the steps **in order**.

---

## PART A: Database (Supabase)

### Step 1: Create the Supabase project
1. Go to **https://supabase.com** and sign up. Signing in with GitHub is easiest.
2. Click **New project**.
   - **Name:** `stock-register`
   - **Database password:** create a strong one and save it somewhere safe.
   - **Region:** **Mumbai (ap-south-1)**, which is closest to UP.
3. Wait about 2 minutes for the project to finish starting.

### Step 2: Create the tables
1. In the left menu, open **SQL Editor** and click **New query**.
2. Open `supabase/schema.sql` from the project folder. Copy **all** of it and paste it in.
3. Click **Run**. You should see *"Success. No rows returned."*

> **Already ran `schema.sql` before the rack-number update?** Also run `supabase/update-2-rack-number.sql` once in the SQL Editor. It adds rack numbers without touching existing data.
>
> **Set up before Designation / Plant name were added to Stock OUT?** Also run `supabase/update-3-designation-plant.sql` once in the SQL Editor.

> **Set up before Indents, Gate pass and the Dashboard were added?** Also run `supabase/update-4-indent-gatepass.sql` once in the SQL Editor. It adds cost per unit, place, indents and gate passes without touching existing data. Until you run it, the app shows a yellow "Database update needed" note.

> **Set up before Stock IN against a gate pass was added?** Also run `supabase/update-6-gatepass-stock-in.sql` once in the SQL Editor. It adds the gate pass link on Stock IN and the **Gate passes** screen without touching existing data.

> **Set up before the Vendor register was added?** Also run `supabase/update-7-vendors.sql` once in the SQL Editor (after update 6). It creates the vendor register and links your old Stock IN entries to vendors using the supplier names already typed.

> **Set up before Opening stock was added?** Also run `supabase/update-9-opening-stock.sql` and then `supabase/update-10-opening-vendor.sql` once each in the SQL Editor (after update 8). They add opening stock entry (with vendor and invoice / GRN no.) and the admin on/off switch without touching existing data.

> **Set up before the speed update?** Also run `supabase/update-11-speed.sql` once in the SQL Editor (after update 10), at a time when nobody is saving an entry. It makes saving and loading faster without touching existing data.

> **Set up before the People register was added?** Also run `supabase/update-12-people.sql` once in the SQL Editor (after update 11), at a time when nobody is saving an entry. It creates the people register and links your old Stock OUT entries (and goods received back on gate passes) to people using the "Issued to" names already typed.

> **Set up before cost per unit became optional on opening stock?** Also run `supabase/update-13-opening-cost-optional.sql` once in the SQL Editor (after update 12). Opening stock can then be saved without a cost per unit. It doesn't touch existing data.

> **Set up before the Place list and Plants screen were added?** Also run `supabase/update-14-places.sql` once in the SQL Editor (after update 13), at a time when nobody is saving an entry. It creates the place list from the places already typed on Stock OUT and fills in the plant and place on goods already received back on gate passes. It doesn't change quantities or values.

> **Set up before cost per unit became compulsory on opening stock again?** Also run `supabase/update-15-opening-cost-required.sql` once in the SQL Editor (after update 14). Opening stock then needs a cost per unit of more than 0. Entries already saved aren't changed.

> **Set up before the indent became compulsory for new products?** Also run `supabase/update-16-indent-required.sql` once in the SQL Editor (after update 15). A new product then can't be taken in on Stock IN without an indent. It doesn't touch existing data.

> **Set up before entries could be edited?** Also run `supabase/update-17-edit-movements.sql` once in the SQL Editor (after update 16). It adds **Edit** in the movement log and the edit history without touching existing data.

> **Set up before a product could have more than one barcode?** Also run `supabase/update-19-extra-barcodes.sql` once in the SQL Editor (after update 18). It adds **Other barcodes** on products and the **Barcode not registered** choice on scanning, without touching existing data.

> **Set up before stock was valued by vendor?** Also run `supabase/update-20-stock-by-vendor.sql` once in the SQL Editor (after update 19). It works out the lots for every entry so far. Stock quantities don't change; the value of past Stock OUT entries and gate pass returns is worked out again from the lots.

> **Set up before stock was kept by rack?** Deploy the new code first, then run `supabase/update-22-stock-by-rack.sql` once in the SQL Editor (after update 21), at a time when nobody is saving an entry. It keeps the stock of each product on each rack, adds **Move between racks**, and allows one opening stock entry per rack. Stock OUT entries saved before it are taken off the racks of the stock they used up. Existing entries are not changed.

> **Set up before each barcode's stock was kept on each rack?** Deploy the new code first, then run `supabase/update-23-rack-by-barcode.sql` once in the SQL Editor (after update 22), at a time when nobody is saving an entry. Every rack then keeps its stock barcode by barcode. Moves made before it are shared out to the barcodes that were on the rack at the time, and goods back on a gate pass count as the barcode that went out on it. Stock on each rack doesn't change. The check at the end lists any barcode below zero on a rack (should be none).

### Step 3: Turn off public sign-ups
Go to **Authentication → Sign In / Providers** and switch **OFF** *"Allow new users to sign up"*.
This stops strangers from creating accounts. Only admins can add users, from inside the app.

### Step 4: Create your own login (only yours)
1. Go to **Authentication → Users → Add user → Create new user**.
2. Enter **your** email and a password, and tick **Auto Confirm User**.
3. Click **Create user**.

> Don't create logins for staff here. You'll add them from the app in Part D.

### Step 5: Make yourself admin
In **SQL Editor**, run this, using the same email as in Step 4:
```sql
update public.profiles set role = 'admin', full_name = 'Ujjwal Modi'
where id = (select id from auth.users where email = 'you@teakay.biz');
```
Supabase shows *"Success. No rows returned"* whether or not this changed anything, so **check it**:
```sql
select u.email, p.full_name, p.role
from auth.users u left join public.profiles p on p.id = u.id
where u.email = 'you@teakay.biz';
```
- **role = admin:** done.
- **role = staff:** the email didn't match. Run the update again with the exact email shown.
- **role is empty (NULL):** your profile row is missing. Run:
  ```sql
  insert into public.profiles (id, full_name, role)
  select id, 'Ujjwal Modi', 'admin' from auth.users where email = 'you@teakay.biz'
  on conflict (id) do update set role = 'admin', full_name = excluded.full_name;
  ```
- **No rows:** that login doesn't exist. Check **Authentication → Users** for the exact email.

### Step 6: Copy your three keys
Go to **Project Settings → API Keys**. The **Connect** button also shows them. Copy and keep these three handy:

| Key | What it looks like | Where it's used |
|---|---|---|
| **Project URL** | `https://abcdxyz.supabase.co` | Website |
| **anon / publishable key** | long text | Website (safe in the browser) |
| **service_role / secret key** | long text | **Server only.** Creates users from the app. **Never share it.** |

---

## PART B: Code (GitHub)

### Step 7: Create a GitHub repository
1. Go to **https://github.com** and click **New repository**.
2. Name it `stock-register` and set it to **Private**.
3. **Don't** tick "Add README" or ".gitignore", because the project already has both.
4. Click **Create repository**.

### Step 8: Upload the code
Open a terminal in your project folder (`C:\Users\KIIT\Desktop\Code\stock-register`) and run:
```
git init
git add .
git commit -m "Stock register"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/stock-register.git
git push -u origin main
```
- **If Git says "Please tell me who you are":** run these once, then repeat `git commit`:
  ```
  git config --global user.name "Ujjwal Modi"
  git config --global user.email "your-email@teakay.biz"
  ```
- **If you already ran `git init` and pushed once:** just run `git add .`, then `git commit -m "Update"`, then `git push`.

---

## PART C: Website (Vercel)

### Step 9: Import and add the keys
1. Go to **https://vercel.com**, sign in with GitHub, and click **Add New → Project**.
2. **Import** the `stock-register` repository.
3. Open **Environment Variables** and add all three:

   | Name | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | Project URL |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon / publishable key |
   | `SUPABASE_SERVICE_ROLE_KEY` | service_role / secret key |

   ⚠ Type the names exactly. The secret key's name must **not** start with `NEXT_PUBLIC_`.

4. Click **Deploy**. After about a minute, you get a link like `stock-register.vercel.app`.

**If the project is already deployed and you're adding a key later:**
1. Go to **Settings → Environment Variables** and add the key.
2. Go to **Deployments**, open the **⋯** menu on the latest deployment, and click **Redeploy**. Keys only take effect after a redeploy.

---

## PART D: First sign-in and adding staff

### Step 10: Sign in
Open your Vercel link and sign in with the email and password from Step 4 (the 👁 button in the password box shows what you typed). Next to your name you should see **(admin)** and a **Manage users** button.

### Step 11: Add your staff
1. Click **Manage users**.
2. Fill in **Full name**, **Email**, and **Password** (click **Generate** for an easy one), then pick the **Role**:
   - **Staff:** can scan and enter stock IN and OUT.
   - **Admin:** can also delete wrong entries and manage users.
3. Click **Create login**, then **Copy**. Send the details to the person on WhatsApp.

From the same screen you can also **rename** a user, **reset a password**, **change a role**, or **turn off** the login of someone who leaves. Their old entries stay in the log.

### Step 12: Your first stock entry
1. Under **Indent**, create an indent for the product (a new product can't come in without one).
2. Make sure **Stock IN** is selected.
3. Scan a barcode, or type it and press Enter.
4. It's a new item, so enter its name, category (Mechanical, Electrical, Stationery, Assets, General or Medical) and unit once.
5. Enter the quantity, rack number and cost per unit, pick the indent, then click **Save**.

The item now appears under **All products**.

---

## Daily use

| Task | How |
|---|---|
| See today's position | **Dashboard** (home page) → click the date button and pick a start day and an end day on the calendar (click one day twice for just that day, or **All** for everything since the first stock entry). Click **Low-stock products** or **Error indents** to open those lists. Click a product under **Most moving stock** to open its details, or a plant under **Most stock out plant** to open it on the **Plants** screen for the same dates. |
| Need to buy something | **Indent** → type the product name and pick it from the list (its last cost fills in; anything not in the list becomes a new product) → quantity → **Add to list** → repeat → **Create indents**. Each product gets its own indent number (IND-00001…). |
| Requirement file later | **Indent** → **Pending** → tick the indents → **Generate requirement file (PDF)** |
| Goods arrive | **Stock IN** → scan → quantity, **rack number**, vendor, invoice, **cost per unit**, **indent** → Save. Rack number and cost per unit are compulsory (cost is not asked for gate pass returns); a new product also needs its **low-stock alert** level. Same quantity as pending: indent is **completed**. Less: stays **pending** with the rest. More: saved, and the indent moves to **Error indents**. A product that is **already registered** must come in against an **Indent** or a **Gate pass**; a new product must come in against an **Indent**. |
| Same product, different barcode (another company) | **Stock entry** → scan the new barcode → **Another barcode of an existing product** → pick the product → **Link and continue**. The entry opens on that product, so it is received against the same **Indent** and adds to the same stock. From then on, either barcode opens the product. Or **All products** → open the product → **Other barcodes** → scan or type → **Add barcode**. Only an admin can **Remove** an extra barcode. A barcode can belong to only one product. |
| Stock value by vendor | Every Stock IN is kept as a lot with its barcode, vendor and cost per unit. **Stock OUT** uses up the lots of the barcode that was scanned, oldest first; when those run out, the oldest other lots. **In stock value** is what is left in each lot x that lot's cost. **All products** → open a product → **Stock by vendor** shows what is left from each vendor. Goods back on a gate pass are valued at the cost they went out at. |
| Vendor name on Stock IN | Start typing in **Vendor name**: a list of vendors drops down (ones who supplied this product come first). Pick one, or type a new name. A new name is added to the vendor register automatically. |
| Goods come back (repair, return) | **Stock IN** → scan → **Received against: Gate pass** → type in the gate pass box and pick from the list → quantity → Save. Only gate passes that have this product on them are listed, and the total received back can't be more than what went out on that gate pass. Or open the gate pass under **Gate passes** and click **Receive back** on the item. |
| See vendors | **Vendors** → search by name → filter by **product** (type to search) or **category** → click a vendor to see its details, every product bought from it and every Stock IN from it. Admins can click **Edit details** to rename a vendor or add a note. |
| See a gate pass | **Gate passes** → search by GP number, product, person, plant or place → click one to see when and by whom it was made, every item with quantity, value, issued to, plant and place, and every Stock IN made against it with date and time. |
| Opening stock (stock already in the store) | **Stock entry** → **◆ Opening stock** → scan → quantity counted, rack number, **cost per unit** (compulsory, more than 0) → **Save opening stock**. **Vendor name** and **Invoice / GRN no.** are optional (a new vendor name is added to the vendor register). Staff and admins can do this. One entry per barcode per rack: a product kept on two racks gets one opening entry for each rack, and the form lists the racks already entered. No indent or gate pass needed. It counts in the balance and stock value, but not in the daily Stock IN figures. **All products** → filter **Opening stock entered** shows what is done. A wrong count: admin clicks **Edit** in the movement log and corrects the quantity. |
| Switch opening stock off / on | Admin: **Manage users** → **Opening stock entry** → **Switch OFF**. The option disappears for everyone; entries already made stay. Switch it back **ON** any time, e.g. for a newly found rack. |
| Goods issued | **Stock OUT** → scan → quantity → **From rack**, only when it isn't clear: only racks holding the **scanned barcode** are offered, and the app won't take more of that barcode than the rack holds. If the scanned barcode's stock is on one rack that holds enough, that rack is used without asking (shown next to the barcode). If it is on more than one rack, or the quantity is more than that rack holds, pick the rack from the list (each rack with its stock). Racks with no stock left are never offered. The app won't take more than the rack holds → **Issued to**: type and pick the person from the list (their designation fills in) → **plant name** (list), **place**: type and pick from the list (places already used for that plant come first) → Save. Issued to and designation are compulsory. A name not in the list is added to **People** with the designation typed. Changing the designation of a picked person updates it in People; correcting the picked person's name renames them everywhere (or click **Add as a new person instead**). A place not in the list is added to it automatically when the entry is saved. |
| See a plant | **Plants** → click a plant to see everything issued to it and returned from it (returns on its gate passes). Filter by **place**, **person**, **product**, **OUT / returned** and **date range**. The figures, charts, By place / By person / By product tables and the log all follow the filters; click a row in those tables to filter by it. **Download details (CSV)** gives what the filters show. |
| See people | **People** → search by name → filter by **designation** → click a person to see their details, a chart of stock issued and stock returned by date, and their full stock OUT / returned log. Admins can click **Edit details** to change the name, designation or note. |
| Gate pass | After the stock OUT entries are saved, tick them on the **Movement log** tab (or **Select today's OUT entries**) → **Create gate pass**. It opens the print window for the **3-inch roll printer** and also downloads the A4 PDF. Click a GP number in the log to download the PDF again, or 🖨 next to it to print the 3-inch slip again (also **Gate passes** → open one → **Print gate pass (3-inch)**). In the print window pick the roll printer, set **Margins: None** and **Scale: 100%**. |
| Wrong indent | Admin clicks **Cancel** on a pending indent. |
| Find a product | **All products** → search by name, barcode or rack → filter by in stock, out of stock, low stock, category or rack (a product shows under every rack that holds it) → click a product for its details, **Stock by rack** and history |
| Move stock to another rack | **All products** → click the product → **⇄ Move between racks** → from rack, **barcode** (asked only when the rack holds more than one), to rack, quantity → **Move stock**. **Stock by rack** shows each barcode on each rack with its quantity. Total stock and value don't change. The move shows under **Rack moves**; an admin can **Undo** it with a reason. |
| USB/Bluetooth scanner | Click the barcode box and scan. It types the number and presses Enter. |
| Phone/laptop camera | **Scan with camera** → allow camera access |
| Wrong entry | **Movement log** → **Edit** on the entry → correct it → enter the **reason** → **Save changes**. Admins can change everything except the product and IN / OUT, on any entry. Staff can change vendor / issued to, designation, plant, place, invoice, rack and remarks on their own entries for 24 hours after saving; quantity and cost need an admin. Stock, the indent and the gate pass are checked and recalculated as on a new entry. Wrong product or IN / OUT: admin clicks **Remove entry** in the same window (reason needed), then enter it again. |
| See what was changed | An edited entry shows **EDITED** next to the product in the movement log. Click it to see every change (old → new), who made it, when and why. Removed entries are kept in the history too. |
| Movement log | **Movement log** tab: every saved entry (latest 300), filter by IN / OUT / opening / today and by rack, tick stock OUT entries to create a gate pass, **Download CSV** for the full history. **Stock entry** itself only lists **Entered this session**: the entries you saved since signing in on that browser tab. |
| Menu on phones and tablets | On screens narrower than a laptop, tap **☰** at the top to open the side menu with all sections. |
| Going back | The browser / phone **Back** button goes to the previous screen or closes the open details, instead of leaving the site. |
| Report for Excel | **Download CSV** on All products (downloads what the filters show), on a product's history, or on the Movement log. The All products CSV has one row per barcode per rack: **Barcode** is the barcode on that rack, **Main barcode** is the product's own barcode, and **Qty of this barcode on this rack** is the quantity to add up. A barcode with no stock gets one row with no rack and 0. |

The app refuses a Stock OUT that is more than the stock available, even if two people scan the same item at the same moment.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Page shows **"Setup needed"** | The two `NEXT_PUBLIC_` keys are missing or misspelled in Vercel. Fix them, then **Redeploy**. |
| **Manage users** shows "missing SUPABASE_SERVICE_ROLE_KEY" | Add that key in Vercel, then **Redeploy**. |
| No **Manage users** button | You're not admin. Run the check query in Step 5, fix as shown there, then sign out and back in. |
| "Wrong email or password" | Check the user was created with **Auto Confirm User** ticked (Step 4), or reset the password in Manage users. |
| Camera doesn't open | Allow camera access in the browser settings. It only works on the `https://` Vercel link, not a plain `http://` link. |
| "Could not load data" | Step 2 (`schema.sql`) wasn't run fully. Run it again. This is safe, because existing data isn't touched. |

---

## Optional

- **Your own address:** in Vercel, go to **Settings → Domains** and add e.g. `stock.teakay.co.in`. Then add the DNS record Vercel shows you at your domain provider (Hostinger).
- **Making changes later:** edit the files, then run `git add .`, `git commit -m "change"` and `git push`. Vercel redeploys automatically.
- **Change brand colours:** edit `--brand` and `--brand-2` at the top of `app/globals.css`.
- **Logo:** the app shows `public/teakay-logo.png`. Replace that file to change it.
- **Backups:** the free Supabase plan doesn't give you downloadable backups. Download both CSVs every week, or move to Supabase Pro for daily automatic backups.
- **Run on your own computer:** run `npm install`, copy `.env.example` to `.env.local`, paste in the 3 keys, run `npm run dev`, and open http://localhost:3000

---

## Files in the project

```
app/page.js                      login check → main screen
app/layout.js, app/globals.css   page shell and styles
app/api/admin/users/             server API that creates and updates logins (uses the secret key)
components/Login.js              sign-in screen
components/EditMove.js           edit / remove an entry from the movement log, and its history
components/Register.js           app bar + Stock entry screen: IN/OUT mode, scan box (barcode or product name), movement log
components/Products.js           All products: search, filters, product details and history, CSV
components/Logo.js               Teakay logo (public/teakay-logo.png)
components/EntryForm.js          IN / OUT / opening stock entry slip (cost, indent, plant, place)
components/Dashboard.js          home page: values, low stock, most moving stock, plants, charts
components/BarChart.js           bar chart by date
components/Combo.js              one search box with a drop-down list (gate pass, indent, vendor, product filter)
components/Vendors.js            Vendor register: list, filters, vendor details, products, stock IN
components/Plants.js             Plants: stock OUT / returned per plant, filters by place, person, product, date
components/People.js             People register: list, designation filter, person details, charts, log
components/GatePasses.js         Gate passes list and details (items out, stock IN against each gate pass)
components/Indents.js            create indents, pending / completed / error lists, requirement file
lib/pdf.js                       Requirement file and Gate pass PDFs
lib/gatepassSlip.js              Gate pass slip for the 3-inch roll printer (72 mm print width)
components/CameraScanner.js      live camera barcode scanning
components/AdminUsers.js         Manage users screen (admins only)
lib/supabase.js                  database connection (browser)
lib/supabaseAdmin.js             admin connection (server only)
lib/fetchAll.js                  loads more than 1,000 rows (Supabase sends 1,000 at a time)
lib/format.js                    number/date formatting, CSV download
supabase/schema.sql              run once in Supabase SQL Editor (new setups)
supabase/update-2-rack-number.sql  run once if you set up before rack numbers were added
supabase/update-3-designation-plant.sql  run once if you set up before Designation / Plant name were added
supabase/update-4-indent-gatepass.sql    run once if you set up before Indents / Gate pass / Dashboard were added
supabase/update-5-server-access.sql      run once if Manage users says "Only admins" while you are admin
supabase/update-6-gatepass-stock-in.sql  run once to add Stock IN against a gate pass and the Gate passes screen
supabase/update-7-vendors.sql            run once to add the Vendor register
supabase/update-8-critical.sql           run once to add Critical products
supabase/update-9-opening-stock.sql      run once to add Opening stock and its on/off switch
supabase/update-10-opening-vendor.sql    run once to add vendor and invoice / GRN no. on opening stock
supabase/update-11-speed.sql             run once to make saving and loading faster
supabase/update-12-people.sql            run once to add the People register
supabase/update-13-opening-cost-optional.sql  run once to make cost per unit optional on opening stock
supabase/update-14-places.sql            run once to add the Place list and the Plants screen
supabase/update-15-opening-cost-required.sql  run once to make cost per unit compulsory on opening stock
supabase/update-16-indent-required.sql   run once to make the indent compulsory for a new product on Stock IN
supabase/update-17-edit-movements.sql    run once to add Edit (with history) in the movement log
supabase/update-18-product-code.sql      run once to add the optional product code
supabase/update-19-extra-barcodes.sql    run once to allow more than one barcode per product
supabase/update-20-stock-by-vendor.sql   run once to value stock by vendor lot (uses the scanned barcode)
supabase/update-21-merge-products.sql    run once to merge the duplicate products approved in the merge review (after 19 and 20)
supabase/update-22-stock-by-rack.sql     run once to keep stock rack by rack, with Move between racks (after 21)
supabase/update-23-rack-by-barcode.sql   run once to keep each barcode's stock on each rack (after 22)
components/LinkBarcode.js        unknown barcode: new product, or another barcode of an existing product
.env.example                     list of the 3 keys
```
