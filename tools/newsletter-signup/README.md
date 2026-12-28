# Newsletter signup
Adds people to, and removes them from, the [newsletter Google Group](https://groups.google.com/a/open-austin.org/g/newsletter) without anyone doing it by hand. It is one Google Apps Script project, **Newsletter Signup**, owned by `admin@open-austin.org`. The code here is the copy to review and edit; paste changes into the project.

Two Fillout forms call the script's web address:
- **Volunteer intake form:** the person is added when the newsletter box is ticked.
- **Newsletter form:** Subscribe adds the person and Unsubscribe removes them. The script matches those two words exactly, so changing the answers on the form stops it working until `doPost` is updated.

It never removes a group owner or manager.

The code can also handle the [Join/Unsubscribe Google Form](https://docs.google.com/forms/d/e/1FAIpQLSfh8tClMhUQOcXzFXUq2H1yNElpzFExOdRMzJ1txTc-vn0lbQ/viewform), but that form is not connected.

## Setup
1. Sign in to [Apps Script](https://script.google.com/) as `admin@open-austin.org`. Copy in [Code.gs](Code.gs) and [appsscript.json](appsscript.json). Make the account a manager of the group; being a Workspace administrator is not enough.
2. Run `checkNewsletterAccess` and approve the permissions. It only looks up the group, so it does not prove the account can change members.
3. Run `createNewsletterSecret` once, then deploy as a web app that runs as `admin@open-austin.org` and is open to anyone. The secret is what stops strangers from adding addresses.
4. In Fillout, add a webhook to each form that sends a POST to the web app address, then publish the form. The volunteer form sends `secret`, `newsletter` and `email`, and runs only when the newsletter box is ticked. The newsletter form sends `secret`, `choice` and `email` every time. Keep the secret out of Git, chat and screenshots.

To connect the Google Form instead, set the script property `NEWSLETTER_FORM_ID` to its ID and run `installNewsletterFormTrigger` once. Earlier submissions are not processed.

After a code change, update the existing deployment to a new version so the web address stays the same.

## Checks
Run `node --test tools/newsletter-signup/Code.test.cjs` from the repository root. If someone was not added, look at Executions in the Apps Script project.
