---
name: demo-login
description: How to get a logged-in browser state for the demo through the product's own sign-up flow, and save it. Use when the UI requires an account.
---

# Demo login

1. Open the app with `browser_open`. If the main screen is usable without signing in, no login is needed: report `login.required = false`.
2. Look for "Sign up", "Register", "Create account". Use a clearly fake demo identity in English:
   - name: `Demo User`
   - email: `demo@example.com` (if taken, `demo+<random digits>@example.com`)
   - password: a strong generated one such as `DemoPilot-<random>-2026!`
3. Complete the form with `browser_type` / `browser_click`, then sign in if the app does not do it automatically.
4. Confirm you see the logged-in main screen (Read the screenshot), then call `browser_save_login`.
5. Report `login.required = true`, the account email in `login.account`, and how you created it in `login.notes`. Never report the password.
6. If sign-up needs email verification, an invite, or admin approval, stop and report that a human login is needed.
