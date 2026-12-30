# Stocktaker

## Goal

A digital inventory of things kept at home for a long time, such as Chinese herbs and other dried goods.

In order of importance:

1. **Where is it?** Every item has a location that is easy to record, search and keep up to date.
2. **When does it expire?** For food only. Other items have no date, and that is normal, not a problem to fix.

Not a goal: recording daily or weekly consumables such as milk and vegetables. Don't add features or extra steps for them.

When a choice is unclear, prefer what helps someone find an item over what helps them use up groceries.

## Working on the code

- Plain HTML, CSS and JavaScript modules, with no build step or dependencies to install. Run it with `npx serve -l 3000`.
- `logic.js` holds pure rules with no DOM, `app.js` the interface and sync, and `sheet/Code.gs` the Google Sheet script.
- Pushing to `main` updates the live site on GitHub Pages.
- `sheet/Code.gs` is not deployed from here. The owner pastes it into Apps Script by hand, so say when a change needs that, and whether it also needs a new deployment.
- Don't rename or reorder the Sheet's columns. Sync depends on them.
- Use by is about safety and Best before about quality. Treat an unknown date type as carefully as Use by.
- Item names can be in Chinese, Japanese or English. Search and forms must work for all of them.
- When a form field or the date rules change, update `instructions.html`, which AI assistants follow to add items, and the README.
- Never commit the passcode, the invite link, the Sheet's link or anyone's items.
