"use strict";

const store = require("./store");
const google = require("./google");
const github = require("./github");
const email = require("./email-auth");

const providers = new Map([["google", google], ["github", github], ["email", email]]);

function enabled(provider) {
  return Boolean(store.configured() && providers.get(provider)?.configured());
}

function available() {
  return Object.fromEntries([...providers.keys()].map((name) => [name, enabled(name)]));
}

module.exports = { enabled, available, oauth: (provider) => providers.get(provider), email };
