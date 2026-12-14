/**
 * Utility functions for contact matching and management.
 */

function findPotentialMatches(customerName, orgContacts=window.dataStore.orgContacts, limit = 3) {
    if (!orgContacts || orgContacts.size === 0) {
        return [];
    }

    const normalizeName = (name) => {
        return name.toLowerCase()
                .replace(/&/g, ' and ')
                .replace(/[^\w\s]/g, ' ')
                .replace(/\b(corporation|corpor|corp|incorporated|inc|llc|ltd|limited|company|co|the|and|of)\b/g, '')
                .replace(/\s+/g, ' ')
                .trim();
    };

    const rawSearchKey = customerName.trim().toLowerCase();
    const normalizedSearchKey = normalizeName(rawSearchKey);
    const searchKey = normalizedSearchKey.length > 0 ? normalizedSearchKey : rawSearchKey;

    const allCompanyNames = Array.from(orgContacts.keys()).map(name => ({
        original: name,
        searchable: normalizeName(name) || name
    }));
    
    const options = {
        includeScore: true,
        threshold: 0.4,
        ignoreLocation: true,
        keys: [
            { name: 'searchable', weight: 2 },
            { name: 'original', weight: 1 }
        ]
    };
    
    const fuse = new Fuse(allCompanyNames, options);
    let rawResults = fuse.search(searchKey);

    rawResults.forEach(result => {
        const targetRaw = result.item.original.toLowerCase();
        const targetNorm = result.item.searchable;
        
        const isSubstring = targetRaw.includes(rawSearchKey) || 
                            rawSearchKey.includes(targetRaw) ||
                            targetNorm.includes(searchKey) ||
                            searchKey.includes(targetNorm);

        if (isSubstring) {
            result.score = result.score * 0.1; 
        }
    });

    rawResults.sort((a, b) => a.score - b.score);
    
    const results = rawResults.map(result => ({
        item: result.item.original,
        refIndex: result.refIndex,
        score: result.score
    }));
    
    return results.slice(0, limit);
}

/**
 * Merges contacts from a mismatched company into the correct company and updates the backend.
 */
async function mergeOrganizationContacts(correctCompanyName, mismatchedCompanyName) {
    const orgContacts = window.dataStore.OrgContacts;
    const contactsToUpdate = orgContacts.get(mismatchedCompanyName) || [];

    if (contactsToUpdate.length === 0) return;

    // 1. Call the backend API for each contact
    const updatePromises = contactsToUpdate.map(contact =>
        updateContactCompany(contact.Email, correctCompanyName) 
    );
    await Promise.all(updatePromises);

    // 2. Update in-memory data store
    const correctKey = correctCompanyName.trim().toLowerCase();
    const correctContactsList = orgContacts.get(correctKey) || [];

    contactsToUpdate.forEach(contact => {
      if (!correctContactsList.some(c => c.Email.toLowerCase() === contact.Email.toLowerCase())) {
        correctContactsList.push(contact);
      }
    });

    orgContacts.set(correctKey, correctContactsList);
    orgContacts.delete(mismatchedCompanyName);

    // 3. Write through to IndexedDB
    if (window.idbUtil) {
        await idbUtil.setDataset("OrgContactsData", Object.fromEntries(orgContacts));
    }
}

/**
 * Fetches organizational contacts using a delta query for efficiency.
 */
async function fetchAndProcessOrgContacts(token) {
  let cachedContactsMap = window.dataStore.OrgContacts || new Map();
  const metadata = await idbUtil.getDataset("OrgContactsMetadata") || {};
  let nextLink = metadata.deltaLink;

  if (nextLink) {
    console.log("Found deltaLink. Fetching changes for organizational contacts...");
  } else {
    console.log("No deltaLink found. Performing full sync for organizational contacts...");
    nextLink = 'https://graph.microsoft.com/v1.0/contacts/delta?$select=displayName,companyName,jobTitle,mail';
  }

  try {
    let changes = [];
    while (nextLink) {
      const response = await fetch(nextLink, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!response.ok) throw new Error(`Graph API request failed: ${response.statusText}`);
      const data = await response.json();
      changes = changes.concat(data.value);

      if (data['@odata.deltaLink']) {
        metadata.deltaLink = data['@odata.deltaLink'];
        nextLink = null;
      } else {
        nextLink = data['@odata.nextLink'];
      }
    }

    console.log(`Successfully fetched ${changes.length} changes for contacts.`);

    if (changes.length > 0) {
      for (const contact of changes) {
        const company = (contact.companyName || 'Unknown').trim().toLowerCase();

        if (contact['@removed']) {
          if (cachedContactsMap.has(company)) {
            const companyContacts = cachedContactsMap.get(company).filter(c => c.id !== contact.id);
            if (companyContacts.length > 0) {
              cachedContactsMap.set(company, companyContacts);
            } else {
              cachedContactsMap.delete(company);
            }
          }
        } else {
          const newContact = {
            id: contact.id,
            Name: contact.displayName,
            Title: contact.jobTitle,
            Email: contact.mail
          };
          if (!cachedContactsMap.has(company)) {
            cachedContactsMap.set(company, []);
          }
          const existingContacts = cachedContactsMap.get(company);
          const index = existingContacts.findIndex(c => c.id === newContact.id);
          if (index > -1) {
            existingContacts[index] = newContact;
          } else {
            existingContacts.push(newContact);
          }
        }
      }
      console.log("Applied changes to in-memory contact list.");
    }

    await idbUtil.setDataset("OrgContactsData", Object.fromEntries(cachedContactsMap));
    await idbUtil.setDataset("OrgContactsMetadata", metadata);

    return cachedContactsMap;

  } catch (error) {
    console.error("Error fetching or processing organizational contacts:", error);
    if (metadata.deltaLink) {
      metadata.deltaLink = null;
      await idbUtil.setDataset("OrgContactsMetadata", metadata);
      console.warn("DeltaLink expired; cleared to force full sync.");
    }
    return cachedContactsMap;
  }
}

function normaliseCompanyInfo(frame) {
  const map = {};
  for (const row of frame) {
    const company = String(row.Company || "").trim().replace(/\s+/g, " ").toLowerCase();
    if (!company) continue;

    map[company] = {
      company: row.Company,
      location: row.Location || "",
      business: row.Business || "",
      type: row.Type || "",
      remarks: row.Remarks || "",
      website: row.Website || ""
    };
  }
  return map;
}

function getCustomerDetails(company) {
  const key = company.trim().replace(/\s+/g, " ").toLowerCase();
  return (window.dataStore.CompanyInfo?.dataframe || {})[key] || null;
}

async function updateContactCompany(email, newCompanyName) {
  try {
    const payload = {
      action: 'updateCompany',
      email: email,
      companyName: newCompanyName
    };

    const contactUrl = `${window.BW_CONFIG.BW_BACKEND_BASE_URL}/ContactSync?code=${window.BW_CONFIG.BW_BACKEND_CODE}`;

    const response = await fetch(contactUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`API Error: ${response.status} - ${errorText}`);
    }

    const result = await response.text();
    console.log('Successfully sent update request:', result);
    return result;

  } catch (error) {
    console.error('Error in updateContactCompany:', error);
    throw error;
  }
}

// Export mapping
window.contactUtils = {
    findPotentialMatches,
    normaliseCompanyInfo,
    getCustomerDetails,
    updateContactCompany,
    fetchAndProcessOrgContacts,
    mergeOrganizationContacts
};