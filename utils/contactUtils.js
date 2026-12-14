/**
 * Company and contact data, from Odoo through bw-backend (GET /api/odoo/customers).
 *
 * Builds the shapes the rest of the app uses:
 *   dataStore.CompanyInfo   = { dataframe: { <key>: details }, metadata }     customer panel, pricing toggle, lead form
 *   dataStore.OrgContacts   = Map(<key> -> [{ id, Name, Title, Email, Phone, Type }])   contact cards, reports
 *   dataStore.CompanyAliases = { names: { <lower-case name>: <key> }, normalized: { <normalized name>: <key> } }
 *
 * <key> is the company's QuickBooks name when Odoo has the link (sales use QuickBooks names), else its
 * Odoo name, lower-cased. Look companies up with getCustomerDetails / getCompanyContacts, which also
 * try the other spellings ("ES Windows" finds "ES Windows, LLC").
 */

const WORKBOOK_NOTE_PREFIX = /^From the Customer Contacts 2025 workbook:\s*/gm;
const CUSTOMER_TYPE_LABELS = { reseller: "Reseller", end_user: "End User" };
const CONTACT_TYPE_ORDER = { contact: 0, invoice: 1, other: 2, delivery: 3 };

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function squashName(name) {
  return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeCompanyName(name) {
  return String(name || "").toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\w\s]/g, " ")
    .replace(/\b(corporation|corpor|corp|incorporated|inc|llc|ltd|limited|company|co|the|and|of)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function findPotentialMatches(customerName, orgContacts = window.dataStore.OrgContacts, limit = 3) {
  if (!orgContacts || orgContacts.size === 0) return [];

  const rawSearchKey = customerName.trim().toLowerCase();
  const normalizedSearchKey = normalizeCompanyName(rawSearchKey);
  const searchKey = normalizedSearchKey.length > 0 ? normalizedSearchKey : rawSearchKey;

  const allCompanyNames = Array.from(orgContacts.keys()).map(name => ({
    original: name,
    searchable: normalizeCompanyName(name) || name
  }));

  const fuse = new Fuse(allCompanyNames, {
    includeScore: true,
    threshold: 0.4,
    ignoreLocation: true,
    keys: [{ name: "searchable", weight: 2 }, { name: "original", weight: 1 }]
  });
  const rawResults = fuse.search(searchKey);

  rawResults.forEach(result => {
    const targetRaw = result.item.original.toLowerCase();
    const targetNorm = result.item.searchable;
    const isSubstring = targetRaw.includes(rawSearchKey) || rawSearchKey.includes(targetRaw) ||
                        targetNorm.includes(searchKey) || searchKey.includes(targetNorm);
    if (isSubstring) result.score = result.score * 0.1;
  });
  rawResults.sort((a, b) => a.score - b.score);

  return rawResults.slice(0, limit).map(result => ({ item: result.item.original, refIndex: result.refIndex, score: result.score }));
}

function companyLocation(c) {
  const state = (c.state || "").replace(/\s*\([^)]*\)\s*$/, "");
  return [c.city, state, c.country].filter(Boolean).join(", ");
}

function companyWeight(c) {
  // When two Odoo records share a name, keep the one that looks like the real customer.
  return (c.has_ordered ? 8 : 0) + (c.is_company ? 4 : 0) + (c.customer_type ? 2 : 0) + ((c.contacts || []).length ? 1 : 0);
}

/**
 * Turns the endpoint's answer into CompanyInfo / OrgContacts / CompanyAliases and puts them on the dataStore.
 */
function applyCustomerData(payload, ds = window.dataStore) {
  const companies = payload?.companies || [];
  const chosen = new Map();
  for (const c of companies) {
    const key = squashName(c.qbo_name || c.name);
    if (!key) continue;
    const current = chosen.get(key);
    if (!current || companyWeight(c) > companyWeight(current)) chosen.set(key, c);
  }

  const info = {};
  const contacts = new Map();
  const names = {};
  const normalizedCount = {};
  const normalized = {};
  for (const [key, c] of chosen) {
    info[key] = {
      company: c.name,
      location: companyLocation(c),
      business: CUSTOMER_TYPE_LABELS[c.customer_type] || "",
      customerType: c.customer_type || null,
      type: (c.tags || []).join(", "),
      remarks: (c.notes || "").replace(WORKBOOK_NOTE_PREFIX, "").trim(),
      website: c.website || "",
      odooUrl: c.url || "",
      salesperson: c.salesperson || "",
      paymentTerms: c.payment_terms || "",
      shippingAccount: c.shipping_account || "",
      hasOrdered: !!c.has_ordered
    };
    const people = (c.contacts || [])
      .map(p => ({
        id: p.id,
        Name: p.name || (p.type === "invoice" ? "Accounts payable" : p.type === "delivery" ? "Delivery address" : ""),
        Title: p.title || "",
        Email: p.email || "",
        Phone: p.phone || "",
        Type: p.type || "contact"
      }))
      .sort((a, b) => (CONTACT_TYPE_ORDER[a.Type] ?? 9) - (CONTACT_TYPE_ORDER[b.Type] ?? 9));
    if (people.length) contacts.set(key, people);

    const odooName = squashName(c.name);
    if (odooName && odooName !== key && !chosen.has(odooName)) names[odooName] = key;
    for (const n of new Set([normalizeCompanyName(c.qbo_name || c.name), normalizeCompanyName(c.name)])) {
      if (!n) continue;
      normalizedCount[n] = (normalizedCount[n] || 0) + 1;
      normalized[n] = key;
    }
  }
  // A normalized spelling shared by two companies is ambiguous: leave it out rather than guess.
  for (const n of Object.keys(normalized)) if (normalizedCount[n] > 1) delete normalized[n];

  ds.CompanyInfo = {
    dataframe: info,
    metadata: { source: "odoo", lastModifiedDateTime: payload?.fetched_at, webUrl: payload?.odoo_url ? `${payload.odoo_url}/odoo/contacts` : undefined }
  };
  ds.OrgContacts = contacts;
  ds.CompanyAliases = { names, normalized };
  return { companies: chosen.size, withContacts: contacts.size };
}

function resolveCompanyKey(company) {
  const ds = window.dataStore || {};
  const info = ds.CompanyInfo?.dataframe || {};
  const key = squashName(company);
  if (!key) return null;
  if (info[key]) return key;
  const aliases = ds.CompanyAliases || {};
  if (aliases.names?.[key]) return aliases.names[key];
  return aliases.normalized?.[normalizeCompanyName(company)] || null;
}

function getCustomerDetails(company) {
  const key = resolveCompanyKey(company);
  return key ? (window.dataStore.CompanyInfo?.dataframe || {})[key] || null : null;
}

function getCompanyContacts(company) {
  const key = resolveCompanyKey(company);
  return (key && window.dataStore.OrgContacts?.get(key)) || [];
}

window.contactUtils = {
  escapeHtml,
  findPotentialMatches,
  normalizeCompanyName,
  applyCustomerData,
  resolveCompanyKey,
  getCustomerDetails,
  getCompanyContacts
};
