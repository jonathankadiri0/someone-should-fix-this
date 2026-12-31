"use strict";

async function apiRequest(path, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers },
      signal: controller.signal
    });
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok) {
      const error = new Error(data?.error || "request_failed");
      error.code = data?.error || "request_failed";
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeProblem(problem) {
  const item = typeof problem === "string" ? { text: problem, source: "seed" } : problem;
  if (!item || typeof item.text !== "string" || !item.text.trim()) return null;
  const text = item.text.trim();
  return {
    id: typeof item.id === "string" ? item.id : text,
    text,
    source: ["community", "generated"].includes(item.source) ? item.source : "seed",
    ...(item.source === "community" && typeof item.spottedBy === "string" && item.spottedBy
      ? { spottedBy: item.spottedBy } : {})
  };
}

// A growing bag and immutable visit history are intentionally separate.
function createProblemDeck(problems, random = Math.random) {
  const catalog = [];
  const byId = new Map();
  const byText = new Map();
  const history = [];
  const dealt = new Set();
  let bag = [];
  let position = -1;

  function shuffle(values) {
    for (let i = values.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [values[i], values[j]] = [values[j], values[i]];
    }
    return values;
  }

  function indexOf(problem) {
    const item = normalizeProblem(problem);
    if (!item) return -1;
    const known = byId.get(item.id) ?? byText.get(item.text.toLowerCase());
    if (known !== undefined) return known;
    const index = catalog.length;
    byId.set(item.id, index);
    byText.set(item.text.toLowerCase(), index);
    catalog.push(item);
    return index;
  }

  function add(incoming) {
    const added = [];
    for (const problem of incoming) {
      const before = catalog.length;
      const index = indexOf(problem);
      if (catalog.length > before) added.push(index);
    }
    if (added.length) bag = shuffle([...bag.filter((index) => !dealt.has(index)), ...added]);
    return added.length;
  }

  function refill() {
    bag = shuffle(catalog.map((_, index) => index));
    const last = bag.length - 1;
    if (bag.length > 1 && bag[last] === history[position]?.index) {
      const other = Math.floor(random() * last);
      [bag[last], bag[other]] = [bag[other], bag[last]];
    }
  }

  function current() {
    const item = catalog[history[position]?.index];
    return { item, problem: item?.text, number: position + 1, canGoBack: position > 0 };
  }

  add(problems);
  return {
    add,
    get remaining() { return bag.length; },
    get hasForward() { return position < history.length - 1; },
    get texts() { return catalog.map((item) => item.text); },
    spot() {
      const entry = history[position];
      if (!entry || entry.spotted) return false;
      entry.spotted = true;
      return true;
    },
    next() {
      if (position === history.length - 1) {
        if (!bag.length) refill();
        if (!bag.length) return null;
        const index = bag.pop();
        dealt.add(index);
        history.push({ index, spotted: false });
      }
      position += 1;
      return current();
    },
    back() {
      if (position > 0) position -= 1;
      return current();
    },
    show(problem) {
      const index = indexOf(problem);
      if (index < 0) return null;
      if (history[position]?.index === index) return current();
      dealt.add(index);
      bag = bag.filter((entry) => entry !== index);
      if (history[position + 1]?.index !== index) history.splice(position + 1, 0, { index, spotted: false });
      position += 1;
      return current();
    }
  };
}

(() => {
  const byId = (id) => document.getElementById(id);
  const card = byId("problem-card");
  const statement = byId("problem");
  const problemSource = byId("problem-source");
  const nextButton = byId("next-button");
  const backButton = byId("back-button");
  const dialog = byId("submission-dialog");
  const addButton = byId("add-problem");
  const signOutButton = byId("sign-out");
  const accountPanel = byId("account-panel");
  const googleSignIn = byId("google-sign-in");
  const githubSignIn = byId("github-sign-in");
  const emailSignIn = byId("email-sign-in");
  const signInEmail = byId("sign-in-email");
  const emailSignInSubmit = byId("email-sign-in-submit");
  const emailCodeForm = byId("email-code-form");
  const emailCodeInput = byId("email-code");
  const signupCard = byId("signup-card");
  const signupTitle = byId("signup-card-title");
  const signupStatus = byId("signup-card-status");
  const cardGoogle = byId("card-google");
  const cardGithub = byId("card-github");
  const cardEmail = byId("card-email");
  const cardWeeklyOptIn = byId("card-weekly-optin");
  const dialogWeeklyOptIn = byId("dialog-weekly-optin");
  const newsletterCard = byId("newsletter-card");
  const newsletterForm = byId("newsletter-card-form");
  const newsletterEmail = byId("newsletter-card-email");
  const newsletterStatus = byId("newsletter-card-status");
  const youEmailPrefs = byId("you-email-prefs");
  const youWeeklyToggle = byId("you-weekly-toggle");
  const youStreakToggle = byId("you-streak-toggle");
  const youEmailForm = byId("you-email-form");
  const youEmailInput = byId("you-email-input");
  const youEmailStatus = byId("you-email-status");
  let signupMilestone = 0;
  let signupAuthError = "";
  let newsletterShowing = false;
  let newsletterDismissed = false;
  let sessionSwipes = 0;
  let emailPrefsLoadedFor = null;
  let emailPrefsState = { subscribedWeekly: false, subscribedStreak: false, email: null, hasEmail: false, fixAlerts: false };
  try {
    newsletterDismissed = sessionStorage.getItem("ssft:newsletter-dismissed") === "1"
      || localStorage.getItem("ssft:newsletter-subscribed") === "1";
  } catch {}
  // One question at a time can take over the card: "follow" (tell me when it's fixed) or "build".
  const followCard = byId("follow-card");
  const followForm = byId("follow-form");
  const followGoogle = byId("follow-google");
  const followEmail = byId("follow-email");
  const followStatus = byId("follow-status");
  const buildCard = byId("build-card");
  const buildForm = byId("build-form");
  const buildUrl = byId("build-url");
  const buildStatus = byId("build-status");
  let cardQuestion = null;
  let followAsked = false;
  try { followAsked = sessionStorage.getItem("ssft:follow-asked") === "1"; } catch {}
  const swipeGuide = byId("swipe-guide");
  let displayedProblem = null;
  const youAccount = byId("you-account");
  let dialogContext = "add";
  let signInProblem = null;
  let emailRequestVersion = 0;
  let emailChallenge = null;
  let emailSentTo = "";
  const profilePanel = byId("profile-panel");
  const profileForm = byId("profile-form");
  const profileFields = Object.fromEntries(["name", "country", "role", "industries"]
    .map((key) => [key, byId(`profile-${key}`)]));
  const genderGroup = byId("profile-gender");
  const genderInputs = [...genderGroup.querySelectorAll("input")];
  const profileMessage = byId("profile-message");
  const profileSave = byId("profile-save");
  // Keep country choices and the feed usable on browsers without Intl.DisplayNames.
  const fallbackCountryNames = {
    "AD": "Andorra", "AE": "United Arab Emirates", "AF": "Afghanistan", "AG": "Antigua & Barbuda",
    "AI": "Anguilla", "AL": "Albania", "AM": "Armenia", "AO": "Angola",
    "AQ": "Antarctica", "AR": "Argentina", "AS": "American Samoa", "AT": "Austria",
    "AU": "Australia", "AW": "Aruba", "AX": "Åland Islands", "AZ": "Azerbaijan",
    "BA": "Bosnia & Herzegovina", "BB": "Barbados", "BD": "Bangladesh", "BE": "Belgium",
    "BF": "Burkina Faso", "BG": "Bulgaria", "BH": "Bahrain", "BI": "Burundi",
    "BJ": "Benin", "BL": "St. Barthélemy", "BM": "Bermuda", "BN": "Brunei",
    "BO": "Bolivia", "BQ": "Caribbean Netherlands", "BR": "Brazil", "BS": "Bahamas",
    "BT": "Bhutan", "BV": "Bouvet Island", "BW": "Botswana", "BY": "Belarus",
    "BZ": "Belize", "CA": "Canada", "CC": "Cocos (Keeling) Islands", "CD": "Congo - Kinshasa",
    "CF": "Central African Republic", "CG": "Congo - Brazzaville", "CH": "Switzerland", "CI": "Côte d’Ivoire",
    "CK": "Cook Islands", "CL": "Chile", "CM": "Cameroon", "CN": "China",
    "CO": "Colombia", "CR": "Costa Rica", "CU": "Cuba", "CV": "Cape Verde",
    "CW": "Curaçao", "CX": "Christmas Island", "CY": "Cyprus", "CZ": "Czechia",
    "DE": "Germany", "DJ": "Djibouti", "DK": "Denmark", "DM": "Dominica",
    "DO": "Dominican Republic", "DZ": "Algeria", "EC": "Ecuador", "EE": "Estonia",
    "EG": "Egypt", "EH": "Western Sahara", "ER": "Eritrea", "ES": "Spain",
    "ET": "Ethiopia", "FI": "Finland", "FJ": "Fiji", "FK": "Falkland Islands",
    "FM": "Micronesia", "FO": "Faroe Islands", "FR": "France", "GA": "Gabon",
    "GB": "United Kingdom", "GD": "Grenada", "GE": "Georgia", "GF": "French Guiana",
    "GG": "Guernsey", "GH": "Ghana", "GI": "Gibraltar", "GL": "Greenland",
    "GM": "Gambia", "GN": "Guinea", "GP": "Guadeloupe", "GQ": "Equatorial Guinea",
    "GR": "Greece", "GS": "South Georgia & South Sandwich Islands", "GT": "Guatemala", "GU": "Guam",
    "GW": "Guinea-Bissau", "GY": "Guyana", "HK": "Hong Kong SAR China", "HM": "Heard & McDonald Islands",
    "HN": "Honduras", "HR": "Croatia", "HT": "Haiti", "HU": "Hungary",
    "ID": "Indonesia", "IE": "Ireland", "IL": "Israel", "IM": "Isle of Man",
    "IN": "India", "IO": "British Indian Ocean Territory", "IQ": "Iraq", "IR": "Iran",
    "IS": "Iceland", "IT": "Italy", "JE": "Jersey", "JM": "Jamaica",
    "JO": "Jordan", "JP": "Japan", "KE": "Kenya", "KG": "Kyrgyzstan",
    "KH": "Cambodia", "KI": "Kiribati", "KM": "Comoros", "KN": "St. Kitts & Nevis",
    "KP": "North Korea", "KR": "South Korea", "KW": "Kuwait", "KY": "Cayman Islands",
    "KZ": "Kazakhstan", "LA": "Laos", "LB": "Lebanon", "LC": "St. Lucia",
    "LI": "Liechtenstein", "LK": "Sri Lanka", "LR": "Liberia", "LS": "Lesotho",
    "LT": "Lithuania", "LU": "Luxembourg", "LV": "Latvia", "LY": "Libya",
    "MA": "Morocco", "MC": "Monaco", "MD": "Moldova", "ME": "Montenegro",
    "MF": "St. Martin", "MG": "Madagascar", "MH": "Marshall Islands", "MK": "North Macedonia",
    "ML": "Mali", "MM": "Myanmar (Burma)", "MN": "Mongolia", "MO": "Macao SAR China",
    "MP": "Northern Mariana Islands", "MQ": "Martinique", "MR": "Mauritania", "MS": "Montserrat",
    "MT": "Malta", "MU": "Mauritius", "MV": "Maldives", "MW": "Malawi",
    "MX": "Mexico", "MY": "Malaysia", "MZ": "Mozambique", "NA": "Namibia",
    "NC": "New Caledonia", "NE": "Niger", "NF": "Norfolk Island", "NG": "Nigeria",
    "NI": "Nicaragua", "NL": "Netherlands", "NO": "Norway", "NP": "Nepal",
    "NR": "Nauru", "NU": "Niue", "NZ": "New Zealand", "OM": "Oman",
    "PA": "Panama", "PE": "Peru", "PF": "French Polynesia", "PG": "Papua New Guinea",
    "PH": "Philippines", "PK": "Pakistan", "PL": "Poland", "PM": "St. Pierre & Miquelon",
    "PN": "Pitcairn Islands", "PR": "Puerto Rico", "PS": "Palestinian Territories", "PT": "Portugal",
    "PW": "Palau", "PY": "Paraguay", "QA": "Qatar", "RE": "Réunion",
    "RO": "Romania", "RS": "Serbia", "RU": "Russia", "RW": "Rwanda",
    "SA": "Saudi Arabia", "SB": "Solomon Islands", "SC": "Seychelles", "SD": "Sudan",
    "SE": "Sweden", "SG": "Singapore", "SH": "St. Helena", "SI": "Slovenia",
    "SJ": "Svalbard & Jan Mayen", "SK": "Slovakia", "SL": "Sierra Leone", "SM": "San Marino",
    "SN": "Senegal", "SO": "Somalia", "SR": "Suriname", "SS": "South Sudan",
    "ST": "São Tomé & Príncipe", "SV": "El Salvador", "SX": "Sint Maarten", "SY": "Syria",
    "SZ": "Eswatini", "TC": "Turks & Caicos Islands", "TD": "Chad", "TF": "French Southern Territories",
    "TG": "Togo", "TH": "Thailand", "TJ": "Tajikistan", "TK": "Tokelau",
    "TL": "Timor-Leste", "TM": "Turkmenistan", "TN": "Tunisia", "TO": "Tonga",
    "TR": "Türkiye", "TT": "Trinidad & Tobago", "TV": "Tuvalu", "TW": "Taiwan",
    "TZ": "Tanzania", "UA": "Ukraine", "UG": "Uganda", "UM": "U.S. Outlying Islands",
    "US": "United States", "UY": "Uruguay", "UZ": "Uzbekistan", "VA": "Vatican City",
    "VC": "St. Vincent & Grenadines", "VE": "Venezuela", "VG": "British Virgin Islands", "VI": "U.S. Virgin Islands",
    "VN": "Vietnam", "VU": "Vanuatu", "WF": "Wallis & Futuna", "WS": "Samoa",
    "YE": "Yemen", "YT": "Mayotte", "ZA": "South Africa", "ZM": "Zambia",
    "ZW": "Zimbabwe"
  };
  const countryCodes = Object.keys(fallbackCountryNames);
  const countryNames = typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : { of: (code) => fallbackCountryNames[code] };
  for (const code of ["IE", "GB"]) profileFields.country.add(new Option(countryNames.of(code), code));
  const otherCountries = document.createElement("optgroup");
  otherCountries.label = "Other countries";
  for (const code of countryCodes.filter((code) => !["IE", "GB"].includes(code))
    .sort((a, b) => countryNames.of(a).localeCompare(countryNames.of(b), "en"))) {
    otherCountries.append(new Option(countryNames.of(code), code));
  }
  profileFields.country.append(otherCountries);
  const accountMessage = byId("account-message");
  const writingPanel = byId("writing-panel");
  const submissionForm = byId("submission-form");
  const writingFields = byId("writing-fields");
  const submissionText = byId("submission-text");
  const showFirstName = byId("show-first-name");
  const attributionHint = byId("attribution-hint");
  const anonymousSpotter = byId("anonymous-spotter");
  const privacyMessage = byId("privacy-message");
  const characterCount = byId("character-count");
  const submissionMessage = byId("submission-message");
  const submissionSubmit = byId("submission-submit");
  const suggestionBox = byId("submission-suggestion");
  const suggestionText = byId("suggestion-text");
  const useSuggestionButton = byId("use-suggestion");
  const seeButton = byId("see-problem");
  const addAnotherButton = byId("add-another");
  const reasons = {
    too_short: "It’s too short. Say a bit more about the problem.",
    too_long: "Keep it under 200 characters.",
    not_one_sentence: "Keep it to one sentence.",
    question: "Write it as a statement, not a question.",
    has_link_or_contact: "Leave out links, emails, phone numbers and handles.",
    shouting: "Please don’t write it in capitals.",
    not_a_problem: "Describe a real problem someone might pay to fix, rather than a solution or an idea.",
    too_personal: "It’s about one situation. Make it a problem many people have.",
    names_someone: "It names or targets a person, company or group.",
    unsafe: "It includes content we don’t publish.",
    unclear: "We couldn’t tell what the problem is. Try saying it more plainly."
  };
  // Shown when a rejection can be fixed but no reworded version came back.
  const fixable = ["not_a_problem", "too_personal", "names_someone", "unclear"];
  const example = " Say who has it, what it costs them and why. For example: “Clinics lose money on no-show appointments that they can’t refill in time.”";
  const unavailable = "We couldn’t check it right now. Try again in a minute.";
  let deck = null;
  let nextFeedAttemptAt = 0;
  let prefetchPromise = null;
  let prefetchAttempted = false;
  let navigating = false;
  let navigationVersion = 0;
  let touchStart = null;
  let user = null;
  let authVersion = 0;
  let profileDismissed = false;
  let profileLoadedFor = null;
  let profileVersion = 0;
  let profileSaveRequest = null;
  const dirtyProfileFields = new Set();
  const draftStorageKey = "ssft-pending-draft";
  let pendingDraft = null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftStorageKey));
    sessionStorage.removeItem(draftStorageKey);
    if (typeof saved?.owner === "string" && typeof saved?.text === "string" && saved.text.length <= 200) {
      pendingDraft = saved;
    }
  } catch { /* Sign-in still works when session storage is unavailable. */ }
  let submissionState = "writing";
  let dailyLimitTimer;
  let selectedProblem = null;
  let draftOwner = null;
  let activeAnimation = null;
  let leavingCard = null;
  let dragFrame = 0;
  let discovery;
  let storage;
  try { storage = window.localStorage; } catch { /* Progress still works in memory. */ }
  const progress = createActivityProgress({ storage, request: apiRequest, makeId: createBrowserId,
    onChange(data) { discovery?.renderActivity(data); engagement.refresh(); } });
  const engagement = createEngagement({ request: apiRequest, showProblem: selectProblem,
    onPreload: (problems) => comments.preload(problems), activity: progress, onPay: offerFixAlert });
  const comments = createComments({ request: apiRequest, browserId: engagement.browserId, onSignIn: signInToComment });
  const modalOpen = () => dialog.open || comments.isOpen;
  discovery = createDiscovery({ request: apiRequest, browserId: engagement.browserId, onSelect: selectProblem,
    onSubmit: openDialog, onDiscover() { reserveCardSpace(); }, progress });
  progress.refresh();
  progress.importBrowserActivity(engagement.browserId);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") progress.flush();
    else progress.refresh();
  });
  window.addEventListener("pagehide", () => progress.flush());

  function signupEvent(event) {
    const prompt = `${engagement.browserId}.${signupMilestone}`;
    apiRequest("/api/activity?mode=signup-card", {
      method: "POST", keepalive: true, body: JSON.stringify({ prompt, event })
    }, 5000).catch(() => {});
  }

  function showSignup(direction = 0) {
    if (signupMilestone || user || !displayedProblem || discovery.activeView !== "discover"
      || [cardGoogle, cardGithub, cardEmail].every((control) => control.hidden)) return false;
    const milestone = progress.availablePrompt();
    if (!milestone) return false;
    animateCard(direction);
    signupMilestone = milestone;
    progress.shown(milestone);
    const byEmail = !cardEmail.hidden;
    signupTitle.textContent = byEmail ? "Get told when these get fixed" : "Keep the problems you care about";
    byId("signup-card-copy").textContent = byEmail
      ? "Sign in and we’ll email you when someone builds a fix for the ones you’d pay for."
      : "Sign in to save your reactions and streak.";
    if (byEmail && milestone === FIRST_GOAL) signupTitle.textContent = `That’s ${FIRST_GOAL}! Get told when these get fixed`;
    showGoal(milestone === FIRST_GOAL ? FIRST_GOAL : 0);
    signupStatus.textContent = signupAuthError;
    signupAuthError = "";
    signupCard.hidden = false;
    card.classList.add("is-signup");
    backButton.disabled = false;
    engagement.pause();
    comments.pause();
    byId("feed-message").textContent = signupTitle.textContent;
    signupEvent("signup_card_shown");
    return true;
  }

  function dismissSignup() {
    signupEvent("signup_card_dismissed");
    progress.dismiss();
  }

  function closeQuestion() {
    if (!cardQuestion) return;
    const panel = cardQuestion === "follow" ? followCard : buildCard;
    const moveFocus = panel.contains(document.activeElement);
    cardQuestion = null;
    followCard.hidden = true;
    buildCard.hidden = true;
    card.classList.remove("is-asking");
    followForm.reset();
    buildForm.reset();
    followStatus.textContent = "";
    buildStatus.textContent = "";
    if (moveFocus) nextButton.focus({ preventScroll: true });
  }

  function openQuestion(kind) {
    closeQuestion();
    cardQuestion = kind;
    const panel = kind === "follow" ? followCard : buildCard;
    byId(`${kind}-card-problem`).textContent = displayedProblem.problem;
    for (const id of [`${kind}-form`, `${kind}-dismiss`]) byId(id).hidden = false;
    byId(`${kind}-dismiss`).textContent = kind === "follow" ? "No thanks" : "Not now";
    panel.hidden = false;
    card.classList.add("is-asking");
    // Focus the heading, not the box, so the phone keyboard doesn't jump up uninvited.
    byId(`${kind}-card-title`).focus({ preventScroll: true });
  }

  function finishQuestion(kind, text) {
    const status = kind === "follow" ? followStatus : buildStatus;
    status.textContent = text;
    byId(`${kind}-form`).hidden = true;
    if (kind === "follow") followGoogle.hidden = true;
    byId(`${kind}-dismiss`).textContent = "Done";
    byId(`${kind}-dismiss`).focus({ preventScroll: true });
  }

  function rememberFollowAsked() {
    followAsked = true;
    try { sessionStorage.setItem("ssft:follow-asked", "1"); } catch {}
  }

  function openFollow() {
    if (!displayedProblem) return;
    const oneTap = Boolean(user && emailPrefsState.hasEmail);
    openQuestion("follow");
    followGoogle.hidden = oneTap || googleSignIn.hidden || Boolean(user && user.provider !== "google");
    followForm.hidden = !oneTap && cardEmail.hidden;
    followEmail.hidden = oneTap;
    followEmail.placeholder = followGoogle.hidden ? "Your email" : "Or use your email";
    followEmail.required = !oneTap;
    followForm.classList.toggle("is-one-tap", oneTap);
    byId("follow-submit").textContent = oneTap ? "Yes, email me" : "Get code";
    byId("follow-note").textContent = user
      ? "We only email you about a fix. Stop any time." : "We only email you about a fix. This also makes your free account.";
    apiRequest("/api/activity?mode=ask", { method: "POST", keepalive: true,
      body: JSON.stringify({ browserId: engagement.browserId }) }, 5000).catch(() => {});
  }

  function addMessageButton(message, label, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "follow-inline";
    button.textContent = label;
    button.addEventListener("click", action);
    message.append(" ", button);
  }

  // Straight after "I'd pay for a fix": the moment someone cares most about hearing back.
  async function offerFixAlert(problem, message) {
    if (user && emailPrefsState.fixAlerts) {
      try {
        await apiRequest("/api/follows", { method: "POST", body: JSON.stringify({ problemIds: [problem.id] }) }, 8000);
        if (displayedProblem?.item.id !== problem.id) return;
        message.textContent = "Saved. We’ll email you if someone builds a fix.";
        addMessageButton(message, "Undo", async () => {
          try {
            await apiRequest("/api/follows", { method: "DELETE", body: JSON.stringify({ problemIds: [problem.id] }) }, 8000);
            message.textContent = "Okay, no email for this one.";
          } catch { message.textContent = "Couldn’t undo that. Try again."; }
        });
      } catch { /* The vote itself is saved. */ }
      return;
    }
    // Without Google or email there is no address to tell, so nothing honest to offer.
    if ((cardEmail.hidden && (googleSignIn.hidden || (user && user.provider !== "google"))) || signupMilestone || newsletterShowing || modalOpen()) return;
    if (followAsked) {
      message.textContent = "Saved.";
      addMessageButton(message, "Tell me when it’s fixed", openFollow);
      return;
    }
    message.textContent = "";
    openFollow();
  }

  function openBuild() {
    if (!displayedProblem || signupMilestone || newsletterShowing) return;
    if (!user) return openSignInPanel("build", displayedProblem.item);
    openQuestion("build");
  }

  function browserTimezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; }
  }

  function showNewsletter(direction = 0) {
    if (newsletterShowing || newsletterDismissed || signupMilestone || user || !displayedProblem
      || discovery.activeView !== "discover" || sessionSwipes < 15 || !newsletterCard) return false;
    animateCard(direction);
    newsletterShowing = true;
    newsletterStatus.textContent = "";
    newsletterCard.hidden = false;
    card.classList.add("is-newsletter");
    backButton.disabled = false;
    engagement.pause();
    comments.pause();
    byId("feed-message").textContent = "Get the 5 hottest problems every week";
    return true;
  }

  function dismissNewsletter() {
    newsletterDismissed = true;
    try { sessionStorage.setItem("ssft:newsletter-dismissed", "1"); } catch {}
  }

  function closeNewsletter() {
    if (!newsletterShowing) return;
    const moveFocus = newsletterCard.contains(document.activeElement);
    newsletterShowing = false;
    newsletterCard.hidden = true;
    card.classList.remove("is-newsletter");
    newsletterForm.reset();
    newsletterStatus.textContent = "";
    if (moveFocus) nextButton.focus({ preventScroll: true });
  }

  function closeSignup() {
    if (!signupMilestone) return;
    const moveFocus = signupCard.contains(document.activeElement);
    signupMilestone = 0;
    signupCard.hidden = true;
    card.classList.remove("is-signup");
    cardEmail.reset();
    signupStatus.textContent = "";
    if (moveFocus) nextButton.focus({ preventScroll: true });
  }

  function selectProblem(problem) {
    if (modalOpen()) return;
    ++navigationVersion;
    navigating = false;
    if (!deck) deck = createProblemDeck([problem]);
    render(deck.show(problem), 1);
    reserveCardSpace();
    prefetch();
  }

  function reducedMotion() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function paintDrag() {
    dragFrame = 0;
    if (!touchStart?.dragging || reducedMotion()) return;
    let dx = touchStart.dx;
    // There is nothing to go back to on the first card, so resist like a
    // rubber band instead of following the finger and then doing nothing.
    if (dx > 0 && backButton.disabled) dx = Math.sqrt(dx) * 4;
    const x = touchStart.baseX + dx * .96;
    const angle = touchStart.baseAngle + Math.max(-12, Math.min(12, dx / 40));
    card.style.transform = `translate3d(${x}px, 0, 0) rotate(${angle}deg)`;
  }

  // New visitors don't know the card swipes, so show them once, on their first problem.
  // It also comes back if they try to swipe right before there is anything to go back to.
  function showSwipeGuide(again = false) {
    if (modalOpen() || discovery.activeView !== "discover" || signupMilestone || cardQuestion || progress.hasSwiped()) return;
    if (!again) {
      try { if (localStorage.getItem("ssft:swipe-guide") === "1") return; } catch {}
    }
    swipeGuide.hidden = false;
    swipeGuide.classList.remove("is-done");
    card.classList.add("is-guiding");
  }

  // New visitors get a small goal: their first 8 swipes, which is also when we ask them to sign in.
  const FIRST_GOAL = 8;
  function showGoal(done) {
    const goal = byId("first-goal");
    goal.hidden = !done;
    if (!done) return;
    byId("first-goal-fill").style.width = `${done / FIRST_GOAL * 100}%`;
    byId("first-goal-text").textContent = `${done} of ${FIRST_GOAL}`;
    goal.setAttribute("aria-label", `${done} of your first ${FIRST_GOAL} problems`);
  }

  // After 3 swipes, bring the hand back once if they stop for a moment.
  let nudgeTimer = 0;
  function planNudge(done) {
    clearTimeout(nudgeTimer);
    if (done !== 3) return;
    try { if (localStorage.getItem("ssft:swipe-nudge") === "1") return; } catch {}
    nudgeTimer = setTimeout(() => {
      if (modalOpen() || discovery.activeView !== "discover" || signupMilestone || cardQuestion || touchStart || progress.firstSwipes() !== 3) return;
      try { localStorage.setItem("ssft:swipe-nudge", "1"); } catch {}
      byId("swipe-guide-title").textContent = `3 down, ${FIRST_GOAL - 3} to go`;
      byId("swipe-guide-note").textContent = "Keep swiping";
      swipeGuide.classList.add("is-nudge");
      swipeGuide.hidden = false;
      swipeGuide.classList.remove("is-done");
      card.classList.add("is-guiding");
    }, 2500);
  }

  function hideSwipeGuide() {
    if (!card.classList.contains("is-guiding")) return;
    try { localStorage.setItem("ssft:swipe-guide", "1"); } catch {}
    card.classList.remove("is-guiding");
    swipeGuide.classList.add("is-done");
  }

  function resetDrag(snapBack = true) {
    const start = getComputedStyle(card).transform;
    cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    activeAnimation?.cancel();
    activeAnimation = null;
    touchStart = null;
    card.style.transform = "";
    card.style.willChange = "";
    card.classList.remove("is-dragging");
    if (snapBack && start !== "none" && !reducedMotion() && card.animate) {
      activeAnimation = card.animate([
        { transform: start }, { transform: "translate3d(0, 0, 0) rotate(0deg)" }
      ], { duration: 280, easing: "cubic-bezier(.22,1,.36,1)" });
    }
  }

  function animateCard(direction) {
    if (dragFrame) paintDrag();
    const start = getComputedStyle(card).transform;
    const speed = Math.abs(touchStart?.velocity || 0);
    activeAnimation?.cancel();
    leavingCard?.remove();
    leavingCard = null;
    if (!direction || reducedMotion() || !card.animate) {
      resetDrag(false);
      return;
    }
    const ghost = card.cloneNode(true);
    ghost.removeAttribute("id");
    ghost.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    ghost.classList.add("leaving-card");
    ghost.classList.remove("is-dragging");
    card.parentElement.append(ghost);
    leavingCard = ghost;
    const distance = Math.max(window.innerWidth, card.clientWidth) * -direction * 1.1;
    const outgoing = ghost.animate([
      { transform: start, opacity: 1 },
      { transform: `translate3d(${distance}px, 0, 0) rotate(${-direction * 14}deg)`, opacity: 0 }
    ], { duration: Math.max(180, 300 - speed * 60), easing: "cubic-bezier(.2,.65,.3,1)", fill: "forwards" });
    outgoing.onfinish = () => ghost.remove();
    resetDrag(false);
    activeAnimation = card.animate([
      { transform: "scale(.97)", opacity: .5 },
      { transform: "scale(1)", opacity: 1 }
    ], { duration: 300, easing: "cubic-bezier(.22,1,.36,1)" });
  }

  // Measure using the exact typography/width of the visible card.
  function reserveCardSpace() {
    if (!deck || !card.clientWidth) return;
    const measure = document.createElement("p");
    const cardStyle = getComputedStyle(card);
    measure.className = "problem-statement";
    measure.setAttribute("aria-hidden", "true");
    Object.assign(measure.style, {
      position: "fixed", visibility: "hidden", left: "-10000px",
      width: `${card.clientWidth - parseFloat(cardStyle.paddingLeft) - parseFloat(cardStyle.paddingRight)}px`
    });
    document.body.append(measure);
    let height = 0;
    for (const text of deck.texts) {
      measure.textContent = text;
      height = Math.max(height, measure.getBoundingClientRect().height);
    }
    measure.remove();
    card.style.setProperty("--problem-height", `${Math.ceil(height)}px`);
  }

  // Self-hosted display fonts can finish loading after the initial API response.
  // Reserve space again with their final metrics to keep shuffling stable.
  if (document.fonts) document.fonts.ready.then(reserveCardSpace);

  function render(state, direction = 0) {
    if (!state) return;
    animateCard(direction);
    closeSignup();
    closeNewsletter();
    if (cardQuestion === "follow") rememberFollowAsked();
    closeQuestion();
    displayedProblem = state;
    statement.textContent = state.problem;
    statement.classList.remove("is-status");
    problemSource.hidden = state.item.source !== "community";
    problemSource.textContent = state.item.spottedBy ? `Spotted by ${state.item.spottedBy}` : "Added by a reader";
    byId("feed-message").textContent = "";
    nextButton.disabled = false;
    backButton.disabled = !state.canGoBack;
    card.setAttribute("aria-busy", "false");
    engagement.show(state);
    comments.show(state.item);
    discovery.show(state);
    showGoal(progress.firstSwipes());
    planNudge(direction > 0 ? progress.firstSwipes() : 0);
    if (!direction) showSignup();
  }

  function readBatch(data) {
    if (!Array.isArray(data?.problems)) throw new Error("Invalid problem batch");
    const problems = data.problems.map(normalizeProblem).filter(Boolean);
    if (!problems.length) throw new Error("Empty problem batch");
    return problems;
  }

  async function loadSeeds() {
    // IDs are generated with the backend helper at build time, not Web Crypto.
    // That keeps the bundled feed usable on non-secure local/LAN HTTP origins.
    return readBatch({ problems: await apiRequest("/seed-problems.json", {}, 5000) });
  }

  function prefetch() {
    if (!deck || deck.remaining > 8 || prefetchAttempted || prefetchPromise || Date.now() < nextFeedAttemptAt) return prefetchPromise;
    prefetchAttempted = true;
    prefetchPromise = apiRequest("/api/problems?count=20")
      .then(readBatch)
      .then((problems) => {
        if (deck.add(problems)) {
          prefetchAttempted = false;
          reserveCardSpace();
        }
        engagement.preload(problems);
      })
      .catch(async () => {
        prefetchAttempted = false;
        nextFeedAttemptAt = Date.now() + 10000;
        try {
          const seeds = await loadSeeds();
          deck.add(seeds);
          reserveCardSpace();
          engagement.preload(seeds);
        } catch { /* Keep already-loaded problems if both sources are down. */ }
      })
      .finally(() => { prefetchPromise = null; });
    return prefetchPromise;
  }

  async function next() {
    if (!deck || navigating || modalOpen() || discovery.activeView !== "discover") return;
    hideSwipeGuide();
    if (cardQuestion) dismissQuestion();
    if (signupMilestone) {
      dismissSignup();
      if (!deck.hasForward && !deck.remaining) {
        animateCard(1);
        closeSignup();
      }
    } else if (newsletterShowing) {
      dismissNewsletter();
      if (!deck.hasForward && !deck.remaining) {
        animateCard(1);
        closeNewsletter();
      }
    } else if (!deck.hasForward && deck.spot()) {
      progress.swipe();
      if (!user) sessionSwipes++;
      if (showSignup(1)) return;
      if (showNewsletter(1)) return;
    }
    if (deck.hasForward) {
      render(deck.next(), 1);
      return;
    }
    const hotProblem = discovery.nextHot();
    if (hotProblem) {
      render(deck.show(hotProblem), 1);
      reserveCardSpace();
      prefetch();
      return;
    }
    prefetch();
    const version = ++navigationVersion;
    let restoreNextFocus = false;
    if (!deck.remaining && prefetchPromise) {
      navigating = true;
      resetDrag();
      statement.textContent = "Finding another one…";
      byId("feed-message").textContent = "Finding another one…";
      statement.classList.add("is-status");
      problemSource.hidden = true;
      card.setAttribute("aria-busy", "true");
      restoreNextFocus = document.activeElement === nextButton;
      nextButton.disabled = true;
      backButton.disabled = true;
      engagement.pause();
      comments.pause();
      let timer;
      await Promise.race([
        prefetchPromise,
        new Promise((resolve) => { timer = setTimeout(resolve, 5000); })
      ]);
      clearTimeout(timer);
      if (version !== navigationVersion) return;
      navigating = false;
    }
    const refilling = !deck.remaining;
    render(deck.next(), 1);
    // Disabling a focused button can move focus to body. Don't strand Enter
    // navigation, or steal focus if the reader moved to another control.
    if (restoreNextFocus && document.activeElement === document.body && !modalOpen()) {
      nextButton.focus({ preventScroll: true });
    }
    if (refilling) prefetchAttempted = false;
    prefetch();
  }

  function dismissQuestion() {
    if (cardQuestion === "follow") rememberFollowAsked();
    closeQuestion();
  }

  function back() {
    if (cardQuestion && !modalOpen()) return dismissQuestion();
    if (deck && !navigating && !modalOpen() && discovery.activeView === "discover" && !backButton.disabled) {
      if (signupMilestone) {
        dismissSignup();
        render(displayedProblem, -1);
      } else if (newsletterShowing) {
        dismissNewsletter();
        render(displayedProblem, -1);
      } else render(deck.back(), -1);
    }
  }

  async function loadProblems() {
    let initialBatch = null;
    let fallbackFinished = false;
    let timer;
    function displayFirst(problems) {
      if (deck) {
        deck.add(problems);
        reserveCardSpace();
        engagement.preload(problems);
        return;
      }
      deck = createProblemDeck(problems);
      reserveCardSpace();
      render(deck.next());
      engagement.preload(problems);
      showSwipeGuide();
    }
    // Keep a slow live request alive after the fast seed fallback; generation can exceed five seconds.
    prefetchPromise = apiRequest("/api/problems?count=10")
      .then(readBatch)
      .then((problems) => {
        initialBatch = problems;
        if (fallbackFinished) {
          if (!deck) displayFirst(problems);
          else if (deck.add(problems)) reserveCardSpace();
          engagement.preload(problems);
        }
        return problems;
      })
      .catch(() => {
        nextFeedAttemptAt = Date.now() + 10000;
        return null;
      })
      .finally(() => { prefetchPromise = null; });
    try {
      const live = await Promise.race([
        prefetchPromise,
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), 5000); })
      ]);
      clearTimeout(timer);
      const problems = live || [...await loadSeeds(), ...(initialBatch || [])];
      if (!problems.length) {
        statement.textContent = "No problems yet. Which is its own kind of problem.";
        return;
      }
      displayFirst(problems);
      prefetch();
      if (live) loadSeeds().then((seeds) => { deck.add(seeds); reserveCardSpace(); engagement.preload(seeds); }).catch(() => {});
    } catch {
      statement.textContent = "Couldn’t load the problems. Refresh to try again.";
      statement.classList.add("is-status");
    } finally {
      clearTimeout(timer);
      fallbackFinished = true;
      if (!deck && initialBatch) displayFirst(initialBatch);
      card.setAttribute("aria-busy", "false");
    }
  }

  function needsProfile() {
    return Boolean(user && !user.profileComplete && !profileDismissed);
  }

  function resetProfile() {
    ++profileVersion;
    profileDismissed = false;
    profileLoadedFor = null;
    profileSaveRequest = null;
    dirtyProfileFields.clear();
    showFirstName.checked = false;
    anonymousSpotter.checked = false;
    anonymousSpotter.disabled = true;
    privacyMessage.textContent = "";
    profileMessage.textContent = "";
    profileForm.setAttribute("aria-busy", "false");
    profileSave.disabled = false;
    for (const field of Object.values(profileFields)) {
      field.value = "";
      field.removeAttribute("aria-invalid");
    }
    for (const input of genderInputs) input.checked = false;
    genderGroup.removeAttribute("aria-invalid");
    byId("profile-name-error").textContent = "";
    byId("profile-gender-error").textContent = "";
  }

  function setUser(nextUser) {
    nextUser = typeof nextUser?.id === "string" && ["google", "github", "email", "test"].includes(nextUser.provider) ? nextUser : null;
    if (user?.id !== nextUser?.id) resetProfile();
    if (nextUser && draftOwner && draftOwner !== nextUser.id) resetSubmission();
    user = nextUser;
    progress.setOwner(user?.id || null);
    if (user) showGoal(0);
    byId("you-progress-description").textContent = user
      ? "Your progress is saved to your account." : "Sign in to keep your streak, reactions and spot count.";
    if (user && (signupMilestone || newsletterShowing)) render(displayedProblem);
    if (youEmailPrefs) youEmailPrefs.hidden = !user;
    if (user) {
      syncUserTimezoneAndEmailPrefs(user.id);
    } else {
      emailPrefsLoadedFor = null;
      emailPrefsState = { subscribedWeekly: false, subscribedStreak: false, email: null, hasEmail: false, fixAlerts: false };
      if (youWeeklyToggle) youWeeklyToggle.checked = false;
      if (youStreakToggle) youStreakToggle.checked = false;
      if (youEmailForm) youEmailForm.hidden = true;
      if (youEmailStatus) youEmailStatus.textContent = "";
    }
    comments.setUser(user);
    if (!user?.canShowFirstName) showFirstName.checked = false;
    updateSubmissionControls();
    if (user && needsProfile() && !dirtyProfileFields.has("name") && !profileFields.name.value) {
      profileFields.name.value = typeof user.name === "string" ? user.name.trim().slice(0, 100) : "";
    }
    if (user && pendingDraft) {
      if (pendingDraft.owner === user.id) {
        submissionText.value = pendingDraft.text;
        draftOwner = user.id;
        updateSubmissionControls();
      }
      pendingDraft = null;
    }
  }

  function setSignInProviders(providers) {
    googleSignIn.hidden = providers?.google !== true;
    githubSignIn.hidden = providers?.github !== true;
    emailSignIn.hidden = providers?.email !== true;
    cardGoogle.hidden = googleSignIn.hidden;
    cardGithub.hidden = githubSignIn.hidden;
    cardEmail.hidden = emailSignIn.hidden;
    const canSignIn = !googleSignIn.hidden || !githubSignIn.hidden || !emailSignIn.hidden;
    byId("sign-in-unavailable").hidden = canSignIn;
    comments.setSignInAvailable(canSignIn);
  }

  async function loadProfile() {
    if (!user || profileLoadedFor === user.id) return;
    const owner = user.id;
    const version = authVersion;
    profileLoadedFor = owner;
    try {
      const data = await apiRequest("/api/profile", {}, 5000);
      if (version !== authVersion || user?.id !== owner) return;
      if (!dirtyProfileFields.has("showFirstName")) {
        showFirstName.checked = user.canShowFirstName === true && data?.preferences?.showFirstName === true;
      }
      anonymousSpotter.checked = data?.preferences?.anonymousSpotter === true;
      anonymousSpotter.disabled = false;
      privacyMessage.textContent = "";
      if (!needsProfile()) return;
      for (const [key, field] of Object.entries(profileFields)) {
        if (dirtyProfileFields.has(key)) continue;
        const value = data?.profile?.[key];
        field.value = key === "industries" && Array.isArray(value)
          ? value.join(", ") : typeof value === "string" ? value
            : key === "name" && typeof user.name === "string" ? user.name.trim().slice(0, 100) : "";
      }
      if (!dirtyProfileFields.has("gender")) {
        for (const input of genderInputs) input.checked = input.value === data?.profile?.gender;
      }
    } catch {
      if (version !== authVersion || user?.id !== owner) return;
      profileLoadedFor = null;
      privacyMessage.textContent = "Couldn’t load your privacy settings. Reopen this panel to try again.";
    }
  }

  function showPanel() {
    const profileNeeded = needsProfile();
    const adding = dialogContext === "add";
    const enteringCode = Boolean(emailChallenge);
    accountPanel.hidden = Boolean(user) && !enteringCode;
    profilePanel.hidden = !profileNeeded || enteringCode;
    writingPanel.hidden = !user || profileNeeded || enteringCode;
    signOutButton.hidden = !user;
    youAccount.textContent = user ? "Sign out" : "Sign in";
    youAccount.hidden = !user && googleSignIn.hidden && githubSignIn.hidden && emailSignIn.hidden;
    byId("dialog-title").textContent = enteringCode ? "Check your inbox" : user ? (profileNeeded ? "A bit about you" : "Add a problem")
      : adding ? "Add a problem" : "Sign in";
    byId("account-eyebrow").textContent = enteringCode ? "Nearly there" : adding || user ? "Share a problem" : "Your account";
    byId("account-description").textContent = enteringCode ? `Enter the code we sent to ${emailSentTo}.` : adding
      ? "Sign in to add a problem. Your card is anonymous unless you choose to show your first name."
      : dialogContext === "comments" ? "Sign in to join the conversation."
        : dialogContext === "build" ? "Sign in to add what you’re building to this problem." : "Choose how you’d like to sign in.";
    if (dialog.open) loadProfile();
    if (dialog.open) focusPanel();
  }

  function focusPanel() {
    if (!dialog.open) return;
    if (emailChallenge) emailCodeInput.focus();
    else if (!user) {
      const first = [googleSignIn, githubSignIn, emailSignInSubmit].find((control) => !(control.closest("[hidden]")));
      (first || byId("dialog-cancel")).focus();
    }
    else if (needsProfile()) profileFields.name.focus();
    else if (submissionState === "approved") seeButton.focus();
    else submissionText.focus();
  }

  function openDialog() {
    openSignInPanel("add");
  }

  function openSignInPanel(context, problem = null) {
    dialogContext = context;
    signInProblem = problem;
    showPanel();
    if (!dialog.open) dialog.showModal();
    loadProfile();
    focusPanel();
  }

  function updateSubmissionControls() {
    const length = submissionText.value.trim().length;
    const checking = submissionState === "checking";
    const dailyLimited = submissionState === "daily-limit";
    characterCount.textContent = `${submissionText.value.length}/200`;
    submissionText.readOnly = checking;
    const canShowFirstName = user?.canShowFirstName === true;
    showFirstName.disabled = checking || !canShowFirstName;
    attributionHint.textContent = canShowFirstName
      ? "Your first name from Google will appear on this card and its share preview. We remember your choice for next time."
      : user?.provider === "google" ? "Add a first name to your Google profile, then sign in again to show it on cards."
        : "This account doesn’t have a verified first name to show. Your card will be anonymous.";
    submissionForm.setAttribute("aria-busy", String(checking));
    suggestionBox.hidden = submissionState !== "rejected" || !suggestionText.textContent;
    submissionSubmit.disabled = checking || dailyLimited || length < 10 || length > 200;
    submissionSubmit.hidden = dailyLimited || submissionState === "approved";
    submissionSubmit.textContent = checking ? "Checking…"
      : submissionState === "rejected" || submissionState === "duplicate" ? "Try again" : "Check and add";
  }

  function resetSubmission() {
    clearTimeout(dailyLimitTimer);
    submissionState = "writing";
    selectedProblem = null;
    draftOwner = null;
    submissionText.value = "";
    submissionMessage.textContent = "";
    suggestionText.textContent = "";
    writingFields.hidden = false;
    submissionSubmit.hidden = false;
    seeButton.hidden = true;
    addAnotherButton.hidden = true;
    updateSubmissionControls();
    if (dialog.open) submissionText.focus();
  }

  function showSubmissionResult(result) {
    selectedProblem = normalizeProblem(result.problem);
    if (result.status === "approved" && selectedProblem) {
      submissionState = "approved";
      submissionMessage.textContent = result.shortened
        ? `Added. We tightened the wording a little so it fits the card: “${selectedProblem.text}”`
        : "Added. It’s in the shuffle now.";
      writingFields.hidden = true;
      submissionSubmit.hidden = true;
      seeButton.hidden = false;
      addAnotherButton.hidden = false;
      if (deck) {
        deck.add([selectedProblem]);
        reserveCardSpace();
      }
      if (dialog.open && user) seeButton.focus();
    } else if (result.reason === "duplicate" && selectedProblem) {
      submissionState = "duplicate";
      submissionMessage.textContent = "That one’s already on the site.";
      seeButton.hidden = false;
    } else {
      submissionState = "rejected";
      selectedProblem = null;
      const reason = Object.prototype.hasOwnProperty.call(reasons, result.reason)
        ? reasons[result.reason] : "It doesn’t fit what we publish.";
      suggestionText.textContent = typeof result.suggestion === "string" ? result.suggestion.slice(0, 200) : "";
      submissionMessage.textContent = `Not added: ${reason}${suggestionText.textContent ? " Here’s a wording that would work." : fixable.includes(result.reason) ? example : ""}`;
    }
    updateSubmissionControls();
  }

  addButton.addEventListener("click", openDialog);
  youAccount.addEventListener("click", () => user ? signOutButton.click() : openSignInPanel("account"));
  byId("dialog-cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    touchStart = null;
    ++emailRequestVersion;
    emailSignIn.reset();
    setCodeStep(null);
    emailSignInSubmit.disabled = false;
    emailSignIn.removeAttribute("aria-busy");
    const trigger = dialogContext === "follow" ? (cardQuestion === "follow" ? followEmail : nextButton)
      : dialogContext === "signup-card" ? (signupMilestone ? byId("card-email-input") : nextButton)
      : dialogContext === "comments" ? byId("comments-sign-in")
      : dialogContext === "build" ? byId("build-button") : dialogContext === "account" ? youAccount : addButton;
    trigger.focus();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll("button:not(:disabled), input:not(:disabled), textarea:not(:disabled)")]
      .filter((control) => control.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  function signInReturnPath() {
    const returnUrl = new URL(window.location.href);
    returnUrl.searchParams.delete("auth_error");
    if (dialogContext === "comments" && signInProblem) returnUrl.searchParams.set("comments", signInProblem.id);
    if (dialogContext === "build" && signInProblem) returnUrl.searchParams.set("build", signInProblem.id);
    if (dialogContext === "add") {
      const draft = draftOwner && submissionText.value
        ? { owner: draftOwner, text: submissionText.value } : pendingDraft;
      try {
        if (draft) sessionStorage.setItem(draftStorageKey, JSON.stringify(draft));
        else sessionStorage.removeItem(draftStorageKey);
      } catch { /* Storage is optional. */ }
      returnUrl.searchParams.set("add", "1");
    }
    return returnUrl.pathname + returnUrl.search + returnUrl.hash;
  }

  for (const [provider, button] of [["google", googleSignIn], ["github", githubSignIn]]) {
    button.addEventListener("click", () => {
      window.location.assign(`/api/auth/${provider}?return=${encodeURIComponent(signInReturnPath())}`);
    });
  }
  function cardReturnPath() {
    return `/?signup_card=${engagement.browserId}.${signupMilestone}`;
  }

  for (const [provider, button] of [["google", cardGoogle], ["github", cardGithub]]) {
    button.addEventListener("click", () => {
      window.location.assign(provider === "google" ? googleAlertsUrl(cardReturnPath(), progress.liked())
        : `/api/auth/${provider}?return=${encodeURIComponent(cardReturnPath())}`);
    });
  }
  followGoogle.addEventListener("click", () => {
    const problem = displayedProblem?.item;
    if (!problem) return;
    rememberFollowAsked();
    window.location.assign(googleAlertsUrl(`/?following=${problem.id}`, [problem.id, ...progress.liked()]));
  });

  // Google hands over a confirmed address, so nobody has to find an email first.
  function googleAlertsUrl(returnTo, ids) {
    return `/api/auth/google?${new URLSearchParams({ alerts: "1", return: returnTo,
      follow: [...new Set(ids)].slice(0, 50).join(",") })}`;
  }

  function setCodeStep(challenge, email = "") {
    emailChallenge = challenge;
    emailSentTo = email;
    emailCodeForm.hidden = !challenge;
    byId("sign-in-options").hidden = Boolean(challenge);
    emailCodeForm.reset();
    setCodeBusy(false);
    accountMessage.textContent = "";
  }

  function setCodeBusy(busy) {
    if (busy) emailCodeForm.setAttribute("aria-busy", "true");
    else emailCodeForm.removeAttribute("aria-busy");
    for (const button of emailCodeForm.querySelectorAll("button")) button.disabled = busy;
  }

  async function requestCode(email, options) {
    const { challenge } = await apiRequest("/api/auth/email", { method: "POST",
      body: JSON.stringify({ email, timezone: browserTimezone(), browserId: engagement.browserId, ...options }) }, 15000);
    return challenge;
  }

  function codeRequestError(error) {
    return error.code === "invalid_email" ? "Enter a valid email address."
      : error.status === 429 ? "Too many tries. Wait a bit, then try again." : "Couldn’t send a code. Try again.";
  }

  // Cards keep the address they were given, so going back means closing the panel over them.
  function leaveCodeStep(text = "") {
    const status = dialogContext === "follow" ? followStatus : dialogContext === "signup-card" ? signupStatus : null;
    if (status) {
      dialog.close();
      status.textContent = text;
      return;
    }
    const email = emailSentTo;
    setCodeStep(null);
    showPanel();
    signInEmail.value = email;
    accountMessage.textContent = text;
    signInEmail.focus();
  }

  byId("email-code-back").addEventListener("click", () => leaveCodeStep());
  emailCodeInput.addEventListener("input", () => {
    emailCodeInput.value = emailCodeInput.value.replace(/\D/g, "").slice(0, 6);
    if (emailCodeInput.value.length === 6) emailCodeForm.requestSubmit();
  });
  emailCodeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!emailChallenge || emailCodeForm.hasAttribute("aria-busy")) return;
    const version = ++emailRequestVersion;
    setCodeBusy(true);
    accountMessage.textContent = "";
    try {
      const { returnTo } = await apiRequest("/api/auth/email/callback", { method: "POST",
        body: JSON.stringify({ challenge: emailChallenge, code: emailCodeInput.value }) });
      if (version !== emailRequestVersion) return;
      const target = new URL(returnTo, window.location.href).href;
      if (target === window.location.href) window.location.reload();
      else window.location.assign(target);
    } catch (error) {
      if (version !== emailRequestVersion) return;
      setCodeBusy(false);
      if (error.code === "email_code_exhausted") return leaveCodeStep("Too many tries. Get a new code.");
      if (error.code === "email_code_expired") return leaveCodeStep("That code expired. Get a new one.");
      const left = error.data?.attemptsLeft;
      accountMessage.textContent = error.code === "invalid_email_code"
        ? `That code didn’t work.${Number.isInteger(left) ? ` ${left} ${left === 1 ? "try" : "tries"} left.` : ""}`
        : error.status === 429 ? "Too many tries. Wait a few minutes." : "Couldn’t check your code. Try again.";
      emailCodeInput.focus();
      emailCodeInput.select();
    }
  });

  cardEmail.addEventListener("submit", async (event) => {
    event.preventDefault();
    const milestone = signupMilestone;
    const button = cardEmail.querySelector("button");
    if (!milestone || button.disabled) return;
    button.disabled = true;
    signupStatus.textContent = "";
    try {
      const email = byId("card-email-input").value.trim();
      const challenge = await requestCode(email, { return: cardReturnPath(), weeklyOptIn: Boolean(cardWeeklyOptIn?.checked),
        fixAlerts: true, followIds: progress.liked().slice(0, 50) });
      if (signupMilestone !== milestone || modalOpen()) return;
      setCodeStep(challenge, email);
      openSignInPanel("signup-card");
    } catch (error) {
      if (signupMilestone === milestone) signupStatus.textContent = codeRequestError(error);
    } finally {
      button.disabled = false;
    }
  });
  byId("build-button").addEventListener("click", openBuild);
  for (const id of ["follow-dismiss", "build-dismiss"]) byId(id).addEventListener("click", dismissQuestion);

  followForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = byId("follow-submit");
    const problem = displayedProblem?.item;
    if (!problem || button.disabled) return;
    const email = followEmail.value.trim();
    button.disabled = true;
    followStatus.textContent = "";
    const current = () => cardQuestion === "follow" && displayedProblem?.item.id === problem.id && !modalOpen();
    try {
      if (followEmail.hidden) {
        await apiRequest("/api/follows", { method: "POST", body: JSON.stringify({ problemIds: [problem.id] }) }, 10000);
        emailPrefsState.fixAlerts = true;
        rememberFollowAsked();
        if (current()) finishQuestion("follow", "Done. We’ll email you when there’s a fix.");
        return;
      }
      const challenge = await requestCode(email, { return: `/?following=${problem.id}`, fixAlerts: true,
        followIds: [...new Set([problem.id, ...progress.liked()])].slice(0, 50) });
      rememberFollowAsked();
      if (!current()) return;
      setCodeStep(challenge, email);
      openSignInPanel("follow");
    } catch (error) {
      if (current()) followStatus.textContent = codeRequestError(error);
    } finally {
      button.disabled = false;
    }
  });

  buildForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = byId("build-submit");
    const problem = displayedProblem?.item;
    if (!problem || button.disabled) return;
    button.disabled = true;
    buildStatus.textContent = "";
    const current = () => cardQuestion === "build" && displayedProblem?.item.id === problem.id;
    try {
      await apiRequest("/api/builds", { method: "POST",
        body: JSON.stringify({ problemId: problem.id, link: buildUrl.value }) }, 10000);
      if (current()) finishQuestion("build", "Got it. We’ll check your link, then share it.");
    } catch (error) {
      if (current()) buildStatus.textContent = error.code === "invalid_link" ? "Enter a full web address, like yoursite.com."
        : error.status === 429 ? "That’s enough links for today. Try again tomorrow."
          : error.status === 401 ? "Your sign-in expired. Sign in again." : "That didn’t work. Try again.";
    } finally {
      button.disabled = false;
    }
  });

  emailSignIn.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (emailSignInSubmit.disabled) return;
    const version = ++emailRequestVersion;
    emailSignInSubmit.disabled = true;
    emailSignIn.setAttribute("aria-busy", "true");
    accountMessage.textContent = "";
    try {
      const email = signInEmail.value.trim();
      const challenge = await requestCode(email, { return: signInReturnPath(), weeklyOptIn: Boolean(dialogWeeklyOptIn?.checked) });
      if (version !== emailRequestVersion) return;
      setCodeStep(challenge, email);
      showPanel();
    } catch (error) {
      if (version !== emailRequestVersion) return;
      accountMessage.textContent = codeRequestError(error);
    } finally {
      if (version === emailRequestVersion) {
        emailSignInSubmit.disabled = false;
        emailSignIn.removeAttribute("aria-busy");
      }
    }
  });

  function signInToComment(problem) {
    openSignInPanel("comments", problem);
  }

  for (const [key, field] of [...Object.entries(profileFields), ["gender", genderGroup]]) {
    field.addEventListener("input", () => {
      dirtyProfileFields.add(key);
      field.removeAttribute("aria-invalid");
      if (["name", "gender"].includes(key)) byId(`profile-${key}-error`).textContent = "";
      profileMessage.textContent = "";
    });
  }

  function finishProfile() {
    profileDismissed = true;
    if (user) user.profileComplete = true;
    profileMessage.textContent = "";
    showPanel();
    focusPanel();
  }

  function showRequiredProfileErrors(missing) {
    for (const key of ["name", "gender"]) {
      const invalid = missing.includes(key);
      const field = key === "gender" ? genderGroup : profileFields.name;
      if (invalid) field.setAttribute("aria-invalid", "true");
      else field.removeAttribute("aria-invalid");
      byId(`profile-${key}-error`).textContent = invalid
        ? key === "name" ? "Add your name." : "Choose an option." : "";
    }
    if (missing.includes("name")) profileFields.name.focus();
    else if (missing.includes("gender")) genderInputs[0].focus();
  }

  profileForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!user || profileSaveRequest) return;
    profileMessage.textContent = "";
    showRequiredProfileErrors([]);
    const profile = {};
    for (const key of ["name", "country", "role"]) {
      const value = profileFields[key].value.trim();
      if (value.length > 100) {
        profileMessage.textContent = "Keep this under 100 characters.";
        profileFields[key].setAttribute("aria-invalid", "true");
        profileFields[key].focus();
        return;
      }
      if (value) profile[key] = value;
    }
    const gender = genderInputs.find((input) => input.checked)?.value;
    if (!profile.name) {
      showRequiredProfileErrors(["name"]);
      return;
    }
    if (gender) profile.gender = gender;
    const industries = [...new Map(profileFields.industries.value.split(",")
      .map((value) => value.trim()).filter(Boolean)
      .map((value) => [value.toLowerCase(), value])).values()];
    if (industries.length > 10 || industries.some((value) => value.length > 40)) {
      profileMessage.textContent = industries.length > 10
        ? "Keep it to 10 industries or fewer." : "Keep this under 40 characters.";
      profileFields.industries.setAttribute("aria-invalid", "true");
      profileFields.industries.focus();
      return;
    }
    if (industries.length) profile.industries = industries;
    const version = authVersion;
    const operation = ++profileVersion;
    profileSave.disabled = true;
    profileForm.setAttribute("aria-busy", "true");
    const request = apiRequest("/api/profile", { method: "PUT", body: JSON.stringify(profile) }, 10000);
    profileSaveRequest = request;
    try {
      await request;
      if (version !== authVersion || operation !== profileVersion) return;
      finishProfile();
    } catch (error) {
      if (version !== authVersion || operation !== profileVersion) return;
      const missing = Array.isArray(error.data?.missing)
        ? error.data.missing.filter((key) => ["name", "gender"].includes(key)) : [];
      if (error.code === "profile_required" && missing.length) showRequiredProfileErrors(missing);
      else profileMessage.textContent = "We couldn’t save that. Try again.";
    } finally {
      if (version === authVersion && profileSaveRequest === request) {
        profileSaveRequest = null;
        profileSave.disabled = false;
        profileForm.setAttribute("aria-busy", "false");
      }
    }
  });

  signOutButton.addEventListener("click", async () => {
    signOutButton.disabled = true;
    try {
      await apiRequest("/api/auth/logout", { method: "POST", body: "{}" });
      ++authVersion;
      setUser(null);
      resetProfile();
      resetSubmission();
      pendingDraft = null;
      try { sessionStorage.removeItem(draftStorageKey); } catch { /* Storage is optional. */ }
      accountMessage.textContent = "";
      showPanel();
      const version = authVersion;
      apiRequest("/api/auth/me").then((data) => {
        if (version !== authVersion) return;
        setSignInProviders(data?.providers);
        setUser(data?.user || null);
        showPanel();
      }).catch(() => { /* Logout already cleared the server session. */ });
    } catch {
      openDialog();
      const message = user ? (needsProfile() ? profileMessage : submissionMessage) : accountMessage;
      message.textContent = "Sign-out didn’t work. Try again.";
    } finally {
      signOutButton.disabled = false;
    }
  });

  submissionText.addEventListener("input", () => {
    draftOwner = user?.id || null;
    if (submissionText.value.length > 200) submissionText.value = submissionText.value.slice(0, 200);
    if (submissionState === "duplicate" || submissionState === "daily-limit") {
      clearTimeout(dailyLimitTimer);
      submissionState = "writing";
      selectedProblem = null;
      seeButton.hidden = true;
      submissionMessage.textContent = "";
    }
    updateSubmissionControls();
  });

  showFirstName.addEventListener("change", () => dirtyProfileFields.add("showFirstName"));
  anonymousSpotter.addEventListener("change", async () => {
    const owner = user?.id;
    const version = authVersion;
    const value = anonymousSpotter.checked;
    const current = () => user?.id === owner && authVersion === version;
    if (!owner) return;
    anonymousSpotter.disabled = true;
    privacyMessage.textContent = "Saving…";
    try {
      await apiRequest("/api/profile", { method: "PATCH", body: JSON.stringify({ anonymousSpotter: value }) });
      if (current()) privacyMessage.textContent = "Saved.";
    } catch {
      if (!current()) return;
      anonymousSpotter.checked = !value;
      privacyMessage.textContent = "Couldn’t save your privacy setting. Try again.";
    } finally {
      if (current()) anonymousSpotter.disabled = false;
    }
  });

  submissionForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = submissionText.value.trim();
    if (["checking", "daily-limit"].includes(submissionState) || text.length < 10 || text.length > 200) return;
    if (!user) {
      showPanel();
      focusPanel();
      return;
    }
    const submission = { text, accountId: user.id };
    if (!showFirstName.disabled) {
      submission.showFirstName = showFirstName.checked;
      dirtyProfileFields.add("showFirstName");
    }
    submissionState = "checking";
    draftOwner = user.id;
    const version = authVersion;
    submissionMessage.textContent = "Checking…";
    suggestionText.textContent = "";
    seeButton.hidden = true;
    selectedProblem = null;
    updateSubmissionControls();
    try {
      const data = await apiRequest("/api/submissions", { method: "POST", body: JSON.stringify(submission) });
      if (version !== authVersion) return;
      if (!["approved", "rejected"].includes(data?.status)) throw new Error("Invalid submission result");
      showSubmissionResult(data);
    } catch (error) {
      if (version !== authVersion) return;
      submissionState = "rejected";
      if (error.code === "daily_limit_reached") {
        submissionState = "daily-limit";
        submissionMessage.textContent = "Today’s limit for new problems has been reached. Please try again tomorrow.";
        const retryAfter = Number(error.data?.retryAfter);
        if (Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 86400) {
          dailyLimitTimer = setTimeout(() => {
            if (submissionState !== "daily-limit") return;
            submissionState = "writing";
            submissionMessage.textContent = "";
            updateSubmissionControls();
          }, retryAfter * 1000);
        }
      } else if (error.code === "account_changed") {
        submissionState = "checking";
        const refreshVersion = ++authVersion;
        const session = await apiRequest("/api/auth/me", {}, 5000).catch(() => null);
        if (refreshVersion !== authVersion) return;
        if (session) setSignInProviders(session.providers);
        if (user?.id === session?.user?.id) resetProfile();
        setUser(session?.user);
        resetSubmission();
        showFirstName.checked = false;
        dirtyProfileFields.add("showFirstName");
        if (user) {
          const message = needsProfile() ? profileMessage : submissionMessage;
          message.textContent = "Your account changed. Review your details before submitting.";
        } else {
          accountMessage.textContent = "Your account changed. Sign in again to add a problem.";
        }
        showPanel();
      } else if (error.code === "profile_incomplete") {
        resetProfile();
        setUser({ ...user, profileComplete: false });
        submissionState = "writing";
        submissionMessage.textContent = "";
        showPanel();
        focusPanel();
      } else if (error.status === 401 || error.code === "not_signed_in") {
        ++authVersion;
        setUser(null);
        submissionMessage.textContent = "";
        accountMessage.textContent = "Your sign-in expired. Sign in again to add a problem.";
        showPanel();
        focusPanel();
      } else {
        submissionMessage.textContent = error.code === "rate_limited"
          ? "That’s the limit for now. Try again in an hour."
          : error.code === "invalid_text" ? "Keep it between 10 and 200 characters." : unavailable;
      }
      updateSubmissionControls();
    }
  });

  seeButton.addEventListener("click", () => {
    if (!selectedProblem) return;
    dialog.close();
    discovery.openProblem(selectedProblem);
  });
  addAnotherButton.addEventListener("click", resetSubmission);
  // Fills the box rather than posting, so the reader can still change it.
  useSuggestionButton.addEventListener("click", () => {
    submissionText.value = suggestionText.textContent;
    suggestionText.textContent = "";
    draftOwner = user?.id || null;
    submissionState = "writing";
    submissionMessage.textContent = "Edit it if you like, then add it.";
    updateSubmissionControls();
    submissionText.focus();
  });

  nextButton.addEventListener("click", next);
  backButton.addEventListener("click", back);
  document.addEventListener("keydown", hideSwipeGuide, true);
  window.addEventListener("hashchange", hideSwipeGuide);
  document.addEventListener("keydown", (event) => {
    if (modalOpen() || !deck || discovery.activeView !== "discover" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
    if (event.code === "Space" && event.target instanceof Element) {
      const button = event.target.closest("button");
      if (button && button !== nextButton && button !== backButton) return;
    }
    if (event.code === "Space" || event.key === "ArrowRight") {
      event.preventDefault();
      if (!event.repeat) next();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (!event.repeat) back();
    }
  });

  function startDrag(event) {
    if (!event.isPrimary || event.button !== 0 || navigating || modalOpen() || !deck) return;
    if (event.target instanceof Element && event.target.closest("a, button, input, label")) return;
    const transform = getComputedStyle(card).transform;
    const matrix = new DOMMatrixReadOnly(transform === "none" ? undefined : transform);
    activeAnimation?.cancel();
    card.style.transform = matrix.toString();
    // Promote the layer before the drag starts, not on its first frame.
    card.style.willChange = "transform";
    touchStart = {
      x: event.clientX, y: event.clientY, id: event.pointerId, dx: 0,
      baseX: matrix.m41, baseAngle: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI,
      lastX: event.clientX, lastTime: event.timeStamp, velocity: 0
    };
    card.setPointerCapture(event.pointerId);
  }
  card.addEventListener("pointerdown", startDrag);
  // A swipe anywhere on the guide moves the card underneath. A tap just closes the guide.
  swipeGuide.addEventListener("pointerdown", (event) => {
    hideSwipeGuide();
    startDrag(event);
  });
  card.addEventListener("pointermove", (event) => {
    if (!touchStart || event.pointerId !== touchStart.id) return;
    const dx = event.clientX - touchStart.x;
    const dy = event.clientY - touchStart.y;
    if (!touchStart.dragging) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { resetDrag(); return; }
      if (Math.abs(dx) < 8) return;
      touchStart.dragging = true;
      // Start the card from the finger's position, without jumping the 8px slop.
      touchStart.x += Math.sign(dx) * 8;
    }
    const elapsed = event.timeStamp - touchStart.lastTime;
    if (elapsed > 0) touchStart.velocity = touchStart.velocity * .35 + (event.clientX - touchStart.lastX) / elapsed * .65;
    touchStart.lastX = event.clientX;
    touchStart.lastTime = event.timeStamp;
    touchStart.dx = event.clientX - touchStart.x;
    card.classList.add("is-dragging");
    if (!dragFrame) dragFrame = requestAnimationFrame(paintDrag);
  });
  card.addEventListener("pointerup", (event) => {
    if (!touchStart || event.pointerId !== touchStart.id) return;
    const dx = event.clientX - touchStart.x;
    const dy = event.clientY - touchStart.y;
    const velocity = event.timeStamp - touchStart.lastTime < 100 ? touchStart.velocity : 0;
    // Scale the distance with the card so tablets don't fire on tiny drags.
    const threshold = Math.min(80, Math.max(50, card.clientWidth * .15));
    const flick = Math.abs(dx) >= 24 && Math.abs(velocity) >= .5 && Math.sign(velocity) === Math.sign(dx);
    // A thumb swipe is an arc, so once the drag has locked horizontal, don't
    // reject it for drifting vertically. Before the lock, keep the strict ratio.
    const horizontal = touchStart.dragging || Math.abs(dx) >= Math.abs(dy) * 1.5;
    const swipe = (Math.abs(dx) >= threshold || flick) && horizontal;
    const committed = swipe && (dx < 0 || !backButton.disabled);
    if (committed && event.pointerType === "touch") {
      try { navigator.vibrate?.(8); } catch { /* Haptics are optional. */ }
    }
    if (swipe && dx < 0) next();
    else if (swipe && !backButton.disabled) back();
    const wrongWay = swipe && !committed;
    if (touchStart) resetDrag();
    if (wrongWay) showSwipeGuide(true);
  });
  // touch-action: pan-y lets the page scroll when a gesture starts vertically, but
  // mobile Safari often claims slightly diagonal swipes as scrolls too: the page
  // drifts under the finger and the browser cancels the drag. Pointer events can't
  // stop that, so once a touch looks horizontal, cancel the native scroll here.
  // Vertical-first gestures are left alone so the page still scrolls normally.
  card.addEventListener("touchmove", (event) => {
    if (!touchStart || !event.cancelable || event.touches.length !== 1) return;
    const dx = Math.abs(event.touches[0].clientX - touchStart.x);
    const dy = Math.abs(event.touches[0].clientY - touchStart.y);
    if (touchStart.dragging || (dx > 3 && dx >= dy)) event.preventDefault();
  }, { passive: false });
  card.addEventListener("pointercancel", () => { if (touchStart) resetDrag(); });
  card.addEventListener("lostpointercapture", () => { if (touchStart) resetDrag(); });

  let width = window.innerWidth;
  let height = window.innerHeight;
  window.addEventListener("resize", () => {
    if (width === window.innerWidth && height === window.innerHeight) return;
    width = window.innerWidth;
    height = window.innerHeight;
    reserveCardSpace();
  });
  function fitDialog() {
    const viewport = window.visualViewport;
    if (!viewport) return;
    for (const element of [dialog, byId("comments-sheet")]) {
      element.style.setProperty("--dialog-height", `${Math.max(200, viewport.height - 24)}px`);
      element.style.setProperty("--keyboard-offset", `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`);
    }
  }
  window.visualViewport?.addEventListener("resize", fitDialog);
  window.visualViewport?.addEventListener("scroll", fitDialog);
  fitDialog();

  async function syncUserTimezoneAndEmailPrefs(ownerId) {
    if (!ownerId || emailPrefsLoadedFor === ownerId) return;
    emailPrefsLoadedFor = ownerId;
    const tz = browserTimezone();
    if (tz) {
      apiRequest("/api/subscribers", { method: "PATCH", body: JSON.stringify({ timezone: tz }) }, 5000).catch(() => {});
    }
    try {
      const data = await apiRequest("/api/subscribers", {}, 5000);
      if (user?.id !== ownerId) return;
      emailPrefsState = {
        subscribedWeekly: data?.subscribedWeekly === true,
        subscribedStreak: data?.subscribedStreak === true,
        email: data?.email || null,
        hasEmail: Boolean(data?.hasEmail),
        fixAlerts: data?.fixAlerts === true
      };
      if (youWeeklyToggle) youWeeklyToggle.checked = emailPrefsState.subscribedWeekly;
      if (youStreakToggle) youStreakToggle.checked = emailPrefsState.subscribedStreak;
      if (youEmailInput && emailPrefsState.email) youEmailInput.value = emailPrefsState.email;
      if (youEmailForm) youEmailForm.hidden = true;
    } catch {
      if (user?.id === ownerId) emailPrefsLoadedFor = null;
    }
  }

  async function saveYouEmailPrefs(patch) {
    if (!user) return;
    if (youEmailStatus) youEmailStatus.textContent = "Saving…";
    try {
      const data = await apiRequest("/api/subscribers", {
        method: "PATCH",
        body: JSON.stringify({ ...patch, timezone: browserTimezone() })
      }, 5000);
      emailPrefsState = {
        subscribedWeekly: data?.subscribedWeekly === true,
        subscribedStreak: data?.subscribedStreak === true,
        email: data?.email || emailPrefsState.email,
        hasEmail: data?.hasEmail === true,
        fixAlerts: emailPrefsState.fixAlerts
      };
      if (!data?.pendingConfirmation) {
        if (youWeeklyToggle) youWeeklyToggle.checked = emailPrefsState.subscribedWeekly;
        if (youStreakToggle) youStreakToggle.checked = emailPrefsState.subscribedStreak;
      }
      if (youEmailForm) youEmailForm.hidden = !data?.pendingConfirmation;
      if (youEmailStatus) {
        youEmailStatus.textContent = data?.pendingConfirmation
          ? (data.message || "Check your inbox to confirm your email address.")
          : "Email preferences saved.";
      }
    } catch (error) {
      if (error.code === "email_required" && youEmailForm) {
        youEmailForm.hidden = false;
        youEmailInput?.focus();
        if (youEmailStatus) youEmailStatus.textContent = "Add your email address to enable notifications.";
      } else if (youEmailStatus) {
        youEmailStatus.textContent = error.code === "invalid_email"
          ? "Enter a valid email address."
          : error.code === "email_in_use"
            ? "That email is already linked to another subscription."
            : "Couldn’t save preferences. Try again.";
      }
      if (youWeeklyToggle) youWeeklyToggle.checked = emailPrefsState.subscribedWeekly;
      if (youStreakToggle) youStreakToggle.checked = emailPrefsState.subscribedStreak;
    }
  }

  for (const [toggle, field] of [[youWeeklyToggle, "subscribedWeekly"], [youStreakToggle, "subscribedStreak"]]) {
    toggle?.addEventListener("change", () => {
      if (toggle.checked && !emailPrefsState.hasEmail) {
        if (youEmailForm) youEmailForm.hidden = false;
        youEmailInput?.focus();
        if (youEmailStatus) youEmailStatus.textContent = "Enter your email address below to turn this on.";
        return;
      }
      saveYouEmailPrefs({ [field]: toggle.checked });
    });
  }

  youEmailForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const email = youEmailInput.value.trim();
    if (!email) return;
    saveYouEmailPrefs({
      email,
      subscribedWeekly: Boolean(youWeeklyToggle?.checked),
      subscribedStreak: Boolean(youStreakToggle?.checked)
    });
  });

  newsletterForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = byId("newsletter-card-submit");
    if (button.disabled) return;
    button.disabled = true;
    newsletterStatus.textContent = "";
    try {
      await apiRequest("/api/subscribers", {
        method: "POST",
        body: JSON.stringify({ email: newsletterEmail.value, timezone: browserTimezone() })
      }, 5000);
      newsletterForm.reset();
      newsletterStatus.textContent = "Check your inbox to confirm your subscription.";
      dismissNewsletter();
      try { localStorage.setItem("ssft:newsletter-subscribed", "1"); } catch {}
    } catch (error) {
      newsletterStatus.textContent = error.code === "invalid_email"
        ? "Enter a valid email address." : "Couldn’t subscribe right now. Try again.";
    } finally {
      button.disabled = false;
    }
  });

  const returnUrl = new URL(window.location.href);
  if (returnUrl.searchParams.get("utm_source") === "email") {
    const medium = returnUrl.searchParams.get("utm_medium") || "weekly";
    const campaign = returnUrl.searchParams.get("utm_campaign") || "";
    const visitKey = `ssft:email-visit:${medium}:${campaign}`;
    let alreadyTracked = false;
    try { alreadyTracked = sessionStorage.getItem(visitKey) === "1"; } catch {}
    if (!alreadyTracked) {
      try { sessionStorage.setItem(visitKey, "1"); } catch {}
      apiRequest("/api/email/visit", {
        method: "POST",
        keepalive: true,
        body: JSON.stringify({ medium, campaign })
      }, 5000).catch(() => {});
    }
  }
  const authError = returnUrl.searchParams.get("auth_error");
  const cardReturn = returnUrl.searchParams.has("signup_card");
  const commentReturnId = returnUrl.searchParams.get("comments") || "";
  const buildReturnId = returnUrl.searchParams.get("build") || "";
  const followReturnId = returnUrl.searchParams.get("following") || "";
  const reopenDialog = returnUrl.searchParams.get("add") === "1" || (authError !== null && !commentReturnId && !buildReturnId && !followReturnId && !cardReturn);
  if (buildReturnId || followReturnId || commentReturnId || reopenDialog || cardReturn) {
    returnUrl.searchParams.delete("comments");
    returnUrl.searchParams.delete("build");
    returnUrl.searchParams.delete("following");
    returnUrl.searchParams.delete("add");
    returnUrl.searchParams.delete("auth_error");
    returnUrl.searchParams.delete("signup_card");
    window.history.replaceState(window.history.state, "", returnUrl.pathname + returnUrl.search + returnUrl.hash);
  }
  if (authError !== null) {
    accountMessage.textContent = authError === "cancelled"
      ? "Sign-in was cancelled. Try again when you’re ready."
      : "Sign-in didn’t work. Try again.";
    if (cardReturn) signupAuthError = accountMessage.textContent;
  }
  const initialAuthVersion = authVersion;
  const authReady = apiRequest("/api/auth/me").then((data) => {
    comments.setAvailable(data?.comments !== false);
    if (initialAuthVersion !== authVersion) return;
    setSignInProviders(data?.providers);
    setUser(data?.user || null);
    showPanel();
    showSignup();
  }).catch(() => {
    comments.setAvailable(true);
    setSignInProviders();
  }).finally(() => {
    if (reopenDialog && initialAuthVersion === authVersion) openDialog();
  });
  const feedReady = loadProblems();
  if (/^[0-9a-f]{16}$/.test(commentReturnId)) {
    const problem = apiRequest(`/api/problems?id=${commentReturnId}`, {}, 5000)
      .then((data) => normalizeProblem(data?.problem)).catch(() => null);
    Promise.all([feedReady, authReady, problem]).then(([, , commentReturn]) => {
      if (!commentReturn?.id || modalOpen()) return;
      selectProblem(commentReturn);
      comments.open();
      if (authError && !user && comments.isOpen) signInToComment(commentReturn);
    });
  }
  const returnId = buildReturnId || followReturnId;
  if (/^[0-9a-f]{16}$/.test(returnId)) {
    const problem = apiRequest(`/api/problems?id=${returnId}`, {}, 5000)
      .then((data) => normalizeProblem(data?.problem)).catch(() => null);
    Promise.all([feedReady, authReady, problem]).then(async ([, , found]) => {
      if (!found?.id || modalOpen() || (!user && authError === null)) return;
      selectProblem(found);
      if (buildReturnId) return openBuild();
      if (user) {
        const prefs = await apiRequest("/api/subscribers", {}, 5000).catch(() => null);
        if (displayedProblem?.item.id !== found.id) return;
        if (prefs?.fixAlerts) {
          byId("engagement-message").textContent = "You’re all set. We’ll email you when someone builds a fix.";
          return;
        }
      }
      // Cancelled, or Google didn't share an address: ask again with the email box right there.
      openFollow();
      if (authError !== null) followStatus.textContent = accountMessage.textContent;
      accountMessage.textContent = "";
    });
  }
})();
