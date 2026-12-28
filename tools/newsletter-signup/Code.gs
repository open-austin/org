const NEWSLETTER = Object.freeze({
  group: "newsletter@open-austin.org",
  secretProperty: "NEWSLETTER_WEBHOOK_SECRET",
  formProperty: "NEWSLETTER_FORM_ID",
  formHandler: "handleNewsletterForm",
});

// Fillout calls this for the volunteer form (newsletter: true when the box is ticked) and the newsletter form (choice: "Subscribe" or "Unsubscribe"). Apps Script web apps cannot read request headers, so the shared secret arrives in the JSON body.
function doPost(event) {
  const secret = PropertiesService.getScriptProperties().getProperty(NEWSLETTER.secretProperty);
  if (!secret) throw new Error("Run createNewsletterSecret first.");

  let body;
  try {
    body = JSON.parse(event.postData.contents);
  } catch (error) {
    return newsletterReply_("rejected");
  }
  if (!body || body.secret !== secret) return newsletterReply_("rejected");

  if (body.choice === "Unsubscribe") return newsletterReply_(removeNewsletterMember_(newsletterEmail_(body.email)));
  if (body.choice === "Subscribe" || body.newsletter === true || body.newsletter === "true") {
    return newsletterReply_(addNewsletterMember_(newsletterEmail_(body.email)));
  }
  return newsletterReply_("not requested");
}

// Runs when someone submits the "Join/Unsubscribe from the Open Austin newsletter" Google Form.
function handleNewsletterForm(event) {
  if (!event || !event.response) throw new Error("Expected a form-submit event.");
  const answers = {};
  event.response.getItemResponses().forEach(item => {
    answers[item.getItem().getTitle().trim().replace(/:$/, "").toLowerCase()] = item.getResponse();
  });
  const email = newsletterEmail_(answers["email address"]);
  const choice = answers["i want to"];
  if (choice === "Join") console.log(addNewsletterMember_(email));
  else if (choice === "Unsubscribe") console.log(removeNewsletterMember_(email));
  else throw new Error("The form's Join/Unsubscribe question changed. Update handleNewsletterForm.");
}

function newsletterEmail_(value) {
  const email = String(value || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("The submission has no usable email address.");
  return email;
}

function addNewsletterMember_(email) {
  try {
    CloudIdentityGroups.Groups.Memberships.create(
      { preferredMemberKey: { id: email }, roles: [{ name: "MEMBER" }] },
      newsletterGroupName_()
    );
    return "added";
  } catch (error) {
    if (/already exists/i.test(String(error && error.message))) return "already subscribed";
    throw error;
  }
}

// The forms are public, so they can never remove the people who run the newsletter.
function removeNewsletterMember_(email) {
  const memberships = CloudIdentityGroups.Groups.Memberships;
  let name;
  try {
    name = memberships.lookup(newsletterGroupName_(), { "memberKey.id": email }).name;
  } catch (error) {
    if (/not found|does not exist/i.test(String(error && error.message))) return "not subscribed";
    throw error;
  }
  if (memberships.get(name).roles.some(role => role.name !== "MEMBER")) {
    throw new Error("A newsletter owner or manager asked to unsubscribe. Remove them by hand in Google Groups.");
  }
  memberships.remove(name);
  return "removed";
}

function newsletterGroupName_() {
  return CloudIdentityGroups.Groups.lookup({ "groupKey.id": NEWSLETTER.group }).name;
}

function newsletterReply_(status) {
  return ContentService.createTextOutput(JSON.stringify({ status })).setMimeType(ContentService.MimeType.JSON);
}

// Run by hand to confirm the account can find the group. It changes nothing.
function checkNewsletterAccess() {
  console.log("Found " + NEWSLETTER.group + " as " + newsletterGroupName_());
}

// Run by hand once. Copy the value from Project Settings > Script properties into the Fillout webhook.
function createNewsletterSecret() {
  const properties = PropertiesService.getScriptProperties();
  if (properties.getProperty(NEWSLETTER.secretProperty)) throw new Error("A secret already exists. Delete it in Project Settings to replace it.");
  properties.setProperty(NEWSLETTER.secretProperty, Utilities.getUuid() + Utilities.getUuid());
}

// Run by hand once, after setting NEWSLETTER_FORM_ID in Script properties. Only submissions made after this run are handled.
function installNewsletterFormTrigger() {
  const formId = PropertiesService.getScriptProperties().getProperty(NEWSLETTER.formProperty);
  if (!formId) throw new Error("Set NEWSLETTER_FORM_ID in Project Settings first.");
  if (ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === NEWSLETTER.formHandler)) return;
  ScriptApp.newTrigger(NEWSLETTER.formHandler).forForm(FormApp.openById(formId)).onFormSubmit().create();
}
