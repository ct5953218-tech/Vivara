# Vivara pilot plan

The pilot puts real gifts in real customers' hands on the private network, with a small number
of products and shops. It shows the whole product works end to end before a wider launch.

## 1. Scope

| | Pilot |
| --- | --- |
| Products | 3–5 launch products (acrylic keychain, acrylic plate, bracelet tag, photo frame, necklace) |
| Quantity | 500–2,000 printed gifts in one or two batches |
| Where sold | 2–5 shops plus the existing marketplace |
| Customers | Up to about 2,000 owners and their friends |
| Length | 8 weeks of sales, then 4 weeks of observation (time-locked messages, reveals) |
| Server | One server as in `docs/operations.md`, plus a second machine for backups |
| App | Android, from the company app store |

## 2. Before the pilot: what only the company can provide

These items block the pilot. Each one has a place in the code or settings already.

| Item | Why it blocks | Where it plugs in |
| --- | --- | --- |
| **Real identity source for CIDs** | With the mock, anyone could sign in as any CID | `server/src/modules/identity` (replace the mock); app sign-in screen |
| **Payment decision** | The mock approves everything | Keep store prices at 0 (or no store items) for the pilot, or connect `server/src/modules/payment` |
| **App store details** | The update prompt opens it | `APP_STORE_URL` in `android/app/build.gradle.kts` |
| **App signing key** | Release builds must be signed by the company | Create once, keep offline; build the release APK in Android Studio |
| **Server address and certificate** | Phones must trust the server | `install.sh --host …`, then build `ca.crt` into the app (`docs/operations.md` §3) |
| **Privacy notice and terms texts** | Legal, shown before first use | Texts to be written; a consent screen is a small app change |
| **Storage limit per gift** | Media cost per gift | Admin console → Settings (empty = no limit) |
| **Print supplier test** | 1 cm QR codes must scan reliably | Print a test batch; test with the app on 5+ phone models |

## 3. Go / no-go checklist

Every line must be ticked before the first gift is sold.

**Product**
- [ ] The real identity source is connected and tested with 10 real CIDs.
- [ ] A test print batch scans on at least 5 different Android phones (old and new), at 1 cm and in low light.
- [ ] A release APK, signed with the company key, is installed from the company app store on those phones.
- [ ] A full walk-through on real phones, with real gifts:
  - [ ] Scan, activate, add a message, photo, video and voice note.
  - [ ] Share by CID and by My QR, reveal now and on a date.
  - [ ] A locked message opens on its date.
  - [ ] A notification arrives with the app closed.
  - [ ] Save a copy.
  - [ ] Report an item.
- [ ] Privacy notice and terms approved and shown in the app.

**Server**
- [ ] Installed with `install.sh` on the pilot server. `node dist/cli/acceptance.js` passes all checks (run it inside the API container).
- [ ] Monitoring is on and alerts reach an operator's email.
- [ ] The first backup is made and copied off the server, and the backup passphrase and `.env` are stored safely offline.
- [ ] A restore drill on a spare machine has been done and timed.
- [ ] A load test at 2× the expected pilot peak passes on the pilot hardware (`loadtest/`).
- [ ] The firewall lets 443 in from the phone network and 8443 only from the staff network.

**People**
- [ ] Staff accounts exist for each person, with the right roles and authenticators set up.
- [ ] Support staff have done the playbook drills below on the test server.
- [ ] An on-call person and a backup person are named for the first two weeks.

## 4. What we measure

| Measure | Target | Where to read it |
| --- | --- | --- |
| Gifts activated within 7 days of sale | ≥ 70% | Admin dashboard (activated vs sold; sales from shops) |
| Activated gifts with at least one photo, video or voice note | ≥ 60% | Database query (operations) |
| Memories shared with at least one friend | ≥ 50% | Database query |
| Revealed memories opened by a friend | ≥ 80% | Events / access logs |
| Upload failures (excluding the person's own cancel) | < 2% | System health, Grafana |
| Notifications delivered within 1 minute (phone online) | ≥ 95% | Grafana (push) |
| API availability | ≥ 99.5% | Grafana |
| Support requests per 100 activations | < 5 | Support log |
| Fake or copied codes found | Count and act | Gifts → Flagged |

Weekly pilot review: these numbers, top support issues, and decisions on fixes.

## 5. Support playbook

Support staff use the admin console (role **support**). Every action is in the audit log.
Never ask a customer for their activation code by phone or message.

| The customer says | What to do |
| --- | --- |
| "The code won't scan" | Ask them to type the backup code printed on the card/box. If the code is not genuine: Gifts → look up the code. Not found or not genuine means a fake: collect where it was bought and report it to the product team |
| "Activation code is wrong" / "locked" | Gifts → look up → check the attempts. If locked, wait 60 minutes or **clear lock**, once the purchase is confirmed (receipt). If the card was damaged: **replace activation code**, and hand the new code over in person or by a confirmed channel only |
| "Someone else already activated my gift" | Gifts → look up shows the owner (masked). Ask for proof of purchase; escalate to the team lead. Never move ownership without a lead's approval |
| "My friend can't see the memory" | Check the memory is revealed (friends see "being prepared" before). Check the friend's CID is in the share list. Check the item isn't locked until a date |
| "My video failed" | The app shows the reason, usually too long (over 3 minutes) or an unsupported file. Suggest trimming or recording again. If many fail, tell operations (System health → failed jobs) |
| "I don't get notifications" | Android settings → Apps → Vivara → Notifications on, and battery "Unrestricted". The permanent "Vivara is ready" notification must be present. Check the app's notification server address in Settings |
| "I lost my phone" | The customer signs in on the new phone and uses **Sign out everywhere**. Support can revoke devices in Accounts |
| "Please delete my account" | The customer does it in Settings → Delete my account. Friends are told and have 30 days to save copies |
| Report of harmful content | Moderators: Reports → review → hide the item and/or suspend the account. Opening private content requires a reason and is logged |

**Escalate to operations:** many similar complaints in one hour, anything about the server
not answering, or failed jobs.

**Escalate to the team lead:** ownership disputes, legal or police requests, suspected fakes in a
shop.

## 6. Pilot timeline

| Week | Work |
| --- | --- |
| −4 | Identity source connected; print test batch; release signing key; privacy texts |
| −3 | Pilot server installed; acceptance check; monitoring and backups; restore drill |
| −2 | Load test on pilot hardware; staff accounts; support drills; app on test phones |
| −1 | Go/no-go review; production batch printed and marked printed; shops stocked |
| 0–8 | Sales; daily checks (`docs/operations.md` §4); weekly review |
| 9–12 | Observation: reveals and unlock dates; final report; decide on launch |

## 7. After the pilot

A short report with:
- the measures above;
- the top issues and their fixes;
- the server load seen compared with capacity;
- the cost per gift (printing, storage per memory);
- a recommendation on launch scope, pricing and the storage limit.
