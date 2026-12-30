# Stocktaker

Tracks where things are kept at home and when food expires. It's meant for things you store for a long time, such as Chinese herbs, not weekly groceries. The app is a web page you add to your phone's home screen. Your own Google Sheet stores the data.

## Try it on this computer

```
npx serve -l 3000
```

Open http://localhost:3000. Until you connect a Sheet, items are stored only in that browser.

## 1. Set up the Google Sheet

1. Create a blank Google Sheet, then open **Extensions > Apps Script**.
2. Replace everything in the editor with the contents of `sheet/Code.gs`.
3. To email reminders to more than one person, fill in `REMINDER_EMAILS` at the top. Save.
4. Reload the Sheet. A **Stocktaker** menu appears after a few seconds. Choose **Stocktaker > Set up**.
5. Google asks for permission and warns that the app isn't verified, because it's your own script. Continue through **Advanced**. If it only asked for permission, choose **Set up** again.
6. Copy the passcode it shows. **Stocktaker > Show passcode** shows it again.
7. In Apps Script, choose **Deploy > New deployment > Web app**. Set **Execute as** to *Me* and **Who has access** to *Anyone*, then deploy and copy the link ending in `/exec`.

"Anyone" lets the phones reach the script. Without the passcode it returns no data.

If you change `Code.gs` later, use **Deploy > Manage deployments > Edit > New version** so the link stays the same.

## 2. Put the app online

Phone cameras only work on `https://` pages, so the app needs a web host. Any static host works, such as Netlify, Cloudflare Pages or GitHub Pages. Upload this whole folder; there is nothing to build. The files contain none of your data or your passcode.

## 3. Connect your phones

1. Open the app, tap **Connect Sheet**, and enter the `/exec` link and passcode.
2. Tap the sync status, then **Copy invite link**, and send it to the other person. The link includes the passcode, so keep it private.
3. Add the app to the home screen: **Share > Add to Home Screen** on iPhone, or **Install app** in Chrome on Android.
4. On iPhone, the home screen app starts unconnected. Tap **Connect Sheet** there and paste the invite link.

## Finding things

The home screen opens with your places. Tap one to see what's in it. You can narrow the list by expiry (**Past date**, **Next 30 days**, **Next 6 months**, **No date**) and by category, and combine all three.

Choose **+ New place** or **+ New category** when you add an item to make your own.

## Use by and Best before

Pick the date type printed on the label when you add an item.

- **Use by** is about safety. Past it, the item turns red and the app says not to eat it. Food in the freezer says to check that it was frozen in time.
- **Best before** is about quality. Past it, the item moves to **Past best before** with a yellow outline.
- **Unknown** is treated with the same care as Use by.

The Sheet's row colours and the reminder email follow the same rules.

## Photos

Tap an item, then **Add photo**. The app shrinks the photo and stores it in a private **Stocktaker photos** folder in your Google Drive. The Sheet's Photo column holds a link to it.

An AI assistant can also insert a picture into an item's Photo cell (**Insert > Image > Insert image in cell**). At the next sync, the script moves it to the folder and leaves a link.

The script needs access to Google Drive for this, so only give Sheet edit access to people you trust.

### Updating the script from an earlier version

1. In Apps Script, replace the code with the current `sheet/Code.gs`, put your `REMINDER_EMAILS` back, and save.
2. Reload the Sheet and choose **Stocktaker > Set up**. Google asks for the new permissions.
3. Choose **Deploy > Manage deployments > Edit > New version > Deploy**. The link stays the same.

Categories need the current script. Until it's updated, each phone keeps the categories chosen on it, then sends them to the Sheet.

## Adding items with AI

ChatGPT, Muse or another assistant with a browser can add items in the app. Choose **With AI > Copy prompt** and save the prompt in the assistant. It follows [instructions.html](instructions.html).

Open the invite link in the assistant's browser first, so it's connected to your Sheet. The link includes the passcode.

Several assistants and people can add items at the same time.

## Working in the Sheet directly

- You can edit rows or paste the AI's rows into the `Stock` tab, starting in column A. The app picks them up at the next sync.
- You can fill in the `Category` column for many rows at once.
- Leave the `ID` and `Updated` columns alone.
- Don't rename the tabs or reorder the columns.

Product names and photos come from [Open Food Facts](https://world.openfoodfacts.org), under the Open Database License.
