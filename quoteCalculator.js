/**
 * quoteCalculator.js
 * Handles B2C/B2B pricing from category target margins, box tiers, and grid layout shifting.
 * Margins and rules come from the Brandywine Quoting Margin Brief (Dec 28, 2026).
 * The brief's "Rep" price is B2C here, and its "Reseller" price is B2B.
 */

const quoteCalculator = {
  manualTierOverride: false, // Tracks if the user manually clicked the tier toggle
  useManualMargin: true, // When false, rows with a typed margin fall back to the auto (category/qty) margin

  // Global pricing rules: every tier is worked outward from B2C FB
  rules: {
    ltbMarkup: 33,        // B2C LTB = B2C FB + 33%. B2C HB is halfway between B2C FB and B2C LTB
    b2bDiscount: 10,      // B2B = B2C - 10%, at every tier (dispensers have their own, below)
    // Dispensers have no box tiers: one price at any quantity, less a small discount in bulk
    dispenserBulkQty: 5,
    dispenserBulkDiscount: 5,
    dispenserB2bDiscount: 5
  },

  // Target B2C FB margin (%) by manufacturer and category
  categories: {
    MedmixME:          { group: 'Medmix (Mixpac / Cox)', label: 'ME / MS / MSR', targetMargin: 58 },
    MedmixMixers:      { group: 'Medmix (Mixpac / Cox)', label: 'Standard Mixers', targetMargin: 42 },
    MedmixCartridges:  { group: 'Medmix (Mixpac / Cox)', label: 'Cartridges', targetMargin: 40 },
    MedmixHandheld:    { group: 'Medmix (Mixpac / Cox)', label: 'Handheld Dispensers', parts: 'DMA, DMB, DS 51/53, DM2C 050', targetMargin: 45, bulkPriced: true },
    MedmixDispensers:  { group: 'Medmix (Mixpac / Cox)', label: 'Other Dispensers', targetMargin: 32, bulkPriced: true },
    MedmixPL:          { group: 'Medmix (Mixpac / Cox)', label: 'PLA / PLS / PLB', targetMargin: 38 },
    MedmixAccessories: { group: 'Medmix (Mixpac / Cox)', label: 'Accessories', targetMargin: 41 },
    MedmixKits:        { group: 'Medmix (Mixpac / Cox)', label: 'Conversion kits', targetMargin: 35 },
    MedmixShrouds:     { group: 'Medmix (Mixpac / Cox)', label: 'Shrouds', targetMargin: 29 },
    MedmixOther:       { group: 'Medmix (Mixpac / Cox)', label: 'Medmix Other', targetMargin: 40 },
    NordsonMixers:     { group: 'Nordson', label: 'Nordson Mixers', parts: '770*', targetMargin: 54 },
    NordsonOther:      { group: 'Nordson', label: 'Nordson Other', parts: '766*, 70x*, 736*', targetMargin: 31 },
    BMParts:           { group: 'Brandywine Private Label', label: 'BM parts', targetMargin: 44 },
    Needles:           { group: 'Needles / Tips / Techcon & Misc', label: 'Needles / Tips', parts: 'BN*, TT*', targetMargin: 41 },
    Techcon:           { group: 'Needles / Tips / Techcon & Misc', label: 'Techcon', parts: 'TS*, 1201-, 1212-', targetMargin: 39 },
    Misc:              { group: 'Needles / Tips / Techcon & Misc', label: 'Other / Misc', targetMargin: 37 }
  },

  // Part number patterns, checked in order. They follow the price sheet's categories
  partPatterns: [
    [/^770\d{4}/, 'NordsonMixers'],
    [/^(70\d|736|766)\d{4}(?![A-Z0-9])/, 'NordsonOther'],
    [/^BM(?!AT)/, 'BMParts'],
    [/^(ME|MS|MSR) ?\d/, 'MedmixME'],
    [/^(BSDQ?|KMGQ|M[ABCFGK][HQ][XA]?|MP[FH]|ML|TC|UM) ?\d/, 'MedmixMixers'],
    [/^(A[ABCDFJQ]|KK|PLH) ?[SX]?\d/, 'MedmixCartridges'],
    [/^(AZ )?CKX? ?\d/, 'MedmixKits'],
    [/^SH ?\d/, 'MedmixShrouds'],
    [/^PL[ABS] ?\d/, 'MedmixPL'],
    [/^LA ?\d/, 'MedmixAccessories'],
    [/^(DM[AB][ -]?\d|DS ?5[13]|DM2C ?0?50)/, 'MedmixHandheld'],
    [/^(D[BMP]\d|D(FL|L|PD|PF|PS)[ -]?\d|DS 5\d|PL \d|B26T|E18T|VR\d|AT\d|M300|535-)/, 'MedmixDispensers'],
    [/^(BN(\d|SM)|TT\d|TE7)/, 'Needles'],
    [/^(TS|1201-|1212-)/, 'Techcon']
  ],

  toastShown: false, // Prevent spamming the warning toast

  init: function() {
    this.renderCategoryOptions();
    this.bindEvents();
    this.renderSettingsModal();
  },

  openSettings: function(event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation(); // Stops the accordion from noticing the click
    }
    
    const modalEl = document.getElementById('marginSettingsModal');
    if (modalEl) {
      this.renderSettingsModal(); // Drop edits left over from a dialog closed without saving

      // Get the modal instance or create it if it doesn't exist yet
      const modalInstance = bootstrap.Modal.getOrCreateInstance(modalEl);
      modalInstance.show();
    } else {
      console.error("marginSettingsModal not found in the DOM.");
    }
  },

  bindEvents: function() {
    // Listen for Category Dropdown Change
    const categorySelect = document.getElementById('calcCategorySelect');
    if (categorySelect) {
      categorySelect.addEventListener('change', () => {
        this.updateTierButtons();
        this.recalculateAllRows();
      });
    }

    // Listen for Type Toggle Changes (B2C/B2B)
    document.querySelectorAll('input[name="calcTypeToggle"]').forEach(el => {
      el.addEventListener('change', () => this.recalculateAllRows());
    });

    // Listen for Tier Toggle Changes (FB/HB/LTB)
    document.querySelectorAll('input[name="calcTierToggle"]').forEach(el => {
      el.addEventListener('change', () => {
        this.manualTierOverride = true; 
        this.recalculateAllRows();
      });
    });

    // Horizontal Stretch Logic
    const accordion = document.getElementById('quoteCalculatorCollapse');
    const wrapper = document.getElementById('quoteCalculatorRow');

    if (accordion && wrapper) {
      accordion.addEventListener('show.bs.collapse', () => wrapper.classList.add('expanded-full-width'));
      accordion.addEventListener('hide.bs.collapse', () => wrapper.classList.remove('expanded-full-width'));
    }
  },

  // Category keys grouped by manufacturer, in display order
  getCategoryGroups: function() {
    const groups = {};
    for (const [key, category] of Object.entries(this.categories)) {
      (groups[category.group] = groups[category.group] || []).push(key);
    }
    return groups;
  },

  renderCategoryOptions: function() {
    const categorySelect = document.getElementById('calcCategorySelect');
    if (!categorySelect) return;

    const selected = categorySelect.value || 'Misc';
    let html = '';
    for (const [group, keys] of Object.entries(this.getCategoryGroups())) {
      const options = keys.map(key => {
        const { label, targetMargin } = this.categories[key];
        return `<option value="${key}">${label} \u00b7 ${targetMargin}%</option>`;
      });
      html += `<optgroup label="${group.replace('&', '&amp;')}">${options.join('')}</optgroup>`;
    }
    categorySelect.innerHTML = html;
    categorySelect.value = selected;
    this.updateTierButtons();
  },

  // Dispensers show 1+ and bulk buttons in place of LTB and FB, and have no HB
  updateTierButtons: function() {
    const { bulkPriced } = this.categories[document.getElementById('calcCategorySelect').value];
    const { dispenserBulkQty, dispenserBulkDiscount } = this.rules;
    const setButton = (id, text, title) => {
      const label = document.querySelector(`label[for="${id}"]`);
      label.textContent = text;
      label.title = title;
    };

    if (bulkPriced) {
      setButton('calcTierFB', `${dispenserBulkQty}+`, `Bulk: ${dispenserBulkDiscount}% off`);
      setButton('calcTierLTB', '1+', `Fewer than ${dispenserBulkQty}: full-box price, no markup`);
      // A half-box choice carried over from another category has no button here
      if (document.getElementById('calcTierHB').checked) document.getElementById('calcTierLTB').checked = true;
    } else {
      setButton('calcTierFB', 'FB', 'Full Box');
      setButton('calcTierLTB', 'LTB', 'Less Than Box');
    }
    document.querySelector('label[for="calcTierHB"]').hidden = !!bulkPriced;
  },

  // Part number first; the description only decides parts whose number isn't recognized
  detectCategory: function(partNumber, description) {
    const part = String(partNumber || '').trim().toUpperCase();
    const match = this.partPatterns.find(([pattern]) => pattern.test(part));
    if (match) return match[1];

    const desc = String(description || '').toLowerCase();
    if (/medmix|mixpac|sulzer|\bcox\b/.test(desc)) {
      if (/conversion kit/.test(desc)) return 'MedmixKits';
      if (/shroud/.test(desc)) return 'MedmixShrouds';
      if (/dispenser|applicator|\bgun\b/.test(desc)) {
        return /\b(50 ?ml|handheld|dma|dmb)\b/.test(desc) ? 'MedmixHandheld' : 'MedmixDispensers';
      }
      if (/cartridge/.test(desc)) return 'MedmixCartridges';
      if (/mixer|nozzle/.test(desc)) return 'MedmixMixers';
      return 'MedmixOther';
    }
    if (/nordson/.test(desc)) return /mixer|nozzle/.test(desc) ? 'NordsonMixers' : 'NordsonOther';
    return 'Misc';
  },

  /**
   * Works outward from B2C FB = Cost / (1 - target margin).
   * @param {number} unitCost
   * @param {string} categoryKey - key of this.categories
   * @param {string} tier - 'Full', 'Half' or 'Less' (for dispensers, 'Full' is bulk and the rest are 1+)
   * @param {string} type - 'B2C' or 'B2B'
   */
  getAutoPrice: function(unitCost, categoryKey, tier, type) {
    const { targetMargin, bulkPriced } = this.categories[categoryKey];
    // Half box is halfway between FB and LTB, so it carries half the LTB markup
    const tierMarkup = bulkPriced
      ? { Full: -this.rules.dispenserBulkDiscount, Half: 0, Less: 0 }[tier]
      : { Full: 0, Half: this.rules.ltbMarkup / 2, Less: this.rules.ltbMarkup }[tier];

    const b2cFB = unitCost / (1 - targetMargin / 100);
    const b2cPrice = b2cFB * (1 + tierMarkup / 100);
    const b2bDiscount = bulkPriced ? this.rules.dispenserB2bDiscount : this.rules.b2bDiscount;
    const price = type === 'B2B' ? b2cPrice * (1 - b2bDiscount / 100) : b2cPrice;
    return { targetMargin, tierMarkup, b2bDiscount, b2cFB, b2cPrice, price };
  },

  getNumeric: function(rowElement, selector) {
    const el = rowElement.querySelector(`[data-col="${selector}"]`);
    if (!el) return 0;
    const sanitized = el.textContent.replace(/[^0-9.-]/g, '');
    const num = parseFloat(sanitized);
    return isFinite(num) ? num : 0;
  },

  /**
   * Main entry point for any manual edits in the table
   * @param {HTMLElement} rowElement 
   * @param {string} overrideSource - 'price', 'margin', or null (defaults to standard auto-calc)
   * @param {boolean} isRecalc - true if triggered by a toggle instead of a direct cell edit
   */
  onInputUpdate: function(rowElement, overrideSource = null, isRecalc = false) {
    if (rowElement.classList.contains('placeholder-row')) {
      rowElement.classList.remove('placeholder-row');
    }

    // If user types directly in Qty/Cost/FBQ, clear the manual tier override to auto-sync again
    if (!isRecalc && !overrideSource) {
      this.manualTierOverride = false;
    }

    const qty = this.getNumeric(rowElement, 'quantity');
    const fbq = this.getNumeric(rowElement, 'fbq');
    const unitCost = this.getNumeric(rowElement, 'unitcost');
    
    let price = this.getNumeric(rowElement, 'price');
    let marginStr = rowElement.querySelector('[data-col="margin"]').textContent;
    let margin = parseFloat(marginStr.replace(/[^0-9.-]/g, '')) || 0;

    let tooltipHtml = "";

    // --- MANUAL MARGIN MEMORY ---
    // Remember what the user typed so the header toggle can switch back to it later
    let marginSource = overrideSource;
    if (overrideSource === 'margin') {
      if (/[0-9]/.test(marginStr)) {
        rowElement.dataset.manualMargin = margin;
        this.useManualMargin = true;
      } else {
        delete rowElement.dataset.manualMargin;
      }
      this.updateMarginHeader();
    } else if (overrideSource === 'price' && rowElement.dataset.manualMargin !== undefined) {
      // A typed price replaces any typed margin on this row
      delete rowElement.dataset.manualMargin;
      this.updateMarginHeader();
    } else if (!overrideSource && this.useManualMargin && rowElement.dataset.manualMargin !== undefined) {
      marginSource = 'margin';
      margin = parseFloat(rowElement.dataset.manualMargin);
    }

    // --- TIER DETECTION & SYNC ---
    const categoryKey = document.getElementById('calcCategorySelect').value;
    const { bulkPriced } = this.categories[categoryKey];
    let activeTier = 'Less';
    
    if (this.manualTierOverride) {
      // Use the forced toggle value
      const checkedTier = document.querySelector('input[name="calcTierToggle"]:checked');
      if (checkedTier) activeTier = checkedTier.value;
    } else {
      // Auto-calculate based on qty
      if (bulkPriced) {
        if (qty >= this.rules.dispenserBulkQty) activeTier = 'Full';
      } else if (fbq > 0) {
        if (qty >= fbq) activeTier = 'Full';
        else if (qty >= (fbq / 2)) activeTier = 'Half';
      }
      
      // Sync the UI toggle to match this row's auto-tier
      const tierInput = document.querySelector(`input[name="calcTierToggle"][value="${activeTier}"]`);
      if (tierInput && !tierInput.checked) {
        tierInput.checked = true;
      }
    }

    // --- LOGIC GATE ---
    if (marginSource === 'margin') {
      // User typed a specific margin, calculate price
      if (margin < 100) {
        price = unitCost / (1 - (margin / 100));
      }
      tooltipHtml = `
        <div class="text-start" style="font-size: 0.85rem; min-width: 160px;">
          <div class="fw-bold border-bottom border-secondary pb-1 mb-1">
            <i class="fas fa-edit me-1"></i>Manual Margin Override
          </div>
          <div class="d-flex justify-content-between"><span>Unit Cost:</span> <strong>$${unitCost.toFixed(2)}</strong></div>
          <div class="d-flex justify-content-between"><span>Target Margin:</span> <strong>${margin.toFixed(1)}%</strong></div>
          <div class="border-top border-secondary pt-1 mt-1 text-muted" style="font-size: 0.75rem;">
            <em>Formula: Cost / (1 - Margin)</em>
          </div>
          <div class="text-muted" style="font-size: 0.75rem;">
            <em>Click the Margin header for auto margin</em>
          </div>
        </div>`;

    } else if (marginSource === 'price') {
      // User typed a specific price, calculate margin
      margin = (price > 0) ? ((price - unitCost) / price) * 100 : 0;
      tooltipHtml = `
        <div class="text-start" style="font-size: 0.85rem; min-width: 160px;">
          <div class="fw-bold border-bottom border-secondary pb-1 mb-1">
            <i class="fas fa-edit me-1"></i>Manual Price Override
          </div>
          <div class="d-flex justify-content-between"><span>Unit Cost:</span> <strong>$${unitCost.toFixed(2)}</strong></div>
          <div class="d-flex justify-content-between"><span>Set Price:</span> <strong>$${price.toFixed(2)}</strong></div>
          <div class="border-top border-secondary pt-1 mt-1 text-muted" style="font-size: 0.75rem;">
            <em>Formula: (Price - Cost) / Price</em>
          </div>
        </div>`;
        
    } else {
      // Auto-calculate based on Toggles and Tiers
      const type = document.querySelector('input[name="calcTypeToggle"]:checked').value;
      const tierName = bulkPriced
        ? (activeTier === 'Full' ? `${this.rules.dispenserBulkQty}+` : '1+')
        : { Full: 'FB', Half: 'HB', Less: 'LTB' }[activeTier];

      const auto = this.getAutoPrice(unitCost, categoryKey, activeTier, type);
      price = auto.price;

      // Re-derive the actual margin hitting the books
      margin = (price > 0) ? ((price - unitCost) / price) * 100 : 0;
      
      // Build explanation waterfall
      tooltipHtml = `
        <div class="text-start" style="font-size: 0.85rem; min-width: 200px;">
          <div class="fw-bold border-bottom border-secondary pb-1 mb-1">
            <i class="fas fa-calculator me-1"></i>${this.categories[categoryKey].label} (${type} ${tierName})
          </div>
          <div class="d-flex justify-content-between"><span>Unit Cost:</span> <strong>$${unitCost.toFixed(2)}</strong></div>
          <div class="d-flex justify-content-between"><span>Target ${bulkPriced ? '' : 'FB '}Margin:</span> <strong>${auto.targetMargin}%</strong></div>
          <div class="d-flex justify-content-between"><span>B2C ${bulkPriced ? '1+' : 'FB'}:</span> <strong>$${auto.b2cFB.toFixed(2)}</strong></div>
      `;

      if (auto.tierMarkup !== 0) {
        tooltipHtml += `
          <div class="d-flex justify-content-between">
            <span>B2C ${tierName} (${auto.tierMarkup > 0 ? '+' : ''}${auto.tierMarkup}%):</span> <strong>$${auto.b2cPrice.toFixed(2)}</strong>
          </div>
        `;
      }

      if (type === 'B2B') {
        tooltipHtml += `
          <div class="d-flex justify-content-between text-warning mt-1">
            <span>B2B ${tierName} (-${auto.b2bDiscount}%):</span> <strong>$${price.toFixed(2)}</strong>
          </div>
        `;
      }

      if (!bulkPriced && activeTier === 'Less' && qty * price < 100) {
        tooltipHtml += `
          <div class="text-warning mt-1">LTB pricing is for orders of $100 or more</div>
        `;
      }

      tooltipHtml += `
          <div class="border-top border-secondary pt-1 mt-2 d-flex justify-content-between fw-bold text-info">
            <span>Effective Margin:</span> <span>${margin.toFixed(1)}%</span>
          </div>
          ${rowElement.dataset.manualMargin !== undefined ? `
          <div class="text-muted" style="font-size: 0.75rem;">
            <em>Click the Margin header for your manual margin</em>
          </div>` : ''}
        </div>`;
    }

    const orderTotal = qty * price;
    const totalProfit = (price - unitCost) * qty;

    // Update UI Cells (prevent overwriting price if the user is actively typing in it)
    if (overrideSource !== 'price') {
      rowElement.querySelector('[data-col="price"]').textContent = price.toFixed(2);
    }
    
    rowElement.querySelector('[data-col="ordertotal"]').textContent = moneyFmt.format(orderTotal);
    rowElement.querySelector('[data-col="totalprofit"]').textContent = moneyFmt.format(totalProfit);
    
    // Update Margin Cell
    const marginCell = rowElement.querySelector('[data-col="margin"]');
    
    // Only overwrite the text if we aren't actively typing in it 
    if (overrideSource !== 'margin') {
      marginCell.textContent = margin.toFixed(1) + '%';
    }
    
    marginCell.style.cursor = 'help'; // Visual cue
    
    // --- The Bootstrap 5 Tooltip Fix ---
    let tooltipInstance = bootstrap.Tooltip.getInstance(marginCell);
    
    if (!tooltipInstance) {
      // First time initialization
      marginCell.setAttribute('title', tooltipHtml);
      marginCell.setAttribute('data-bs-html', 'true');
      tooltipInstance = new bootstrap.Tooltip(marginCell);
    } else {
      // Update existing tooltip's internal cache
      marginCell.setAttribute('data-bs-original-title', tooltipHtml);
      
      // If the tooltip is currently visible on the screen, force it to live-update
      if (typeof tooltipInstance.setContent === 'function') {
         tooltipInstance.setContent({ '.tooltip-inner': tooltipHtml });
      }
    }

    this.checkHighValueWarning(orderTotal);
    this.updatePriceDifferenceIndicator();
  },

  recalculateAllRows: function() {
    const tableBody = document.getElementById('quoteCalculatorBody');
    Array.from(tableBody.rows).forEach(row => {
      if (!row.classList.contains('placeholder-row') && this.getNumeric(row, 'quantity') > 0) {
        this.onInputUpdate(row, null, true); // True indicates it's a mass recalculation (won't clear manual override)
      }
    });
  },

  getManualMarginRows: function() {
    const tableBody = document.getElementById('quoteCalculatorBody');
    return Array.from(tableBody.rows).filter(row => row.dataset.manualMargin !== undefined);
  },

  // Header click: flip between typed margins and the category/qty auto margin
  toggleMarginMode: function() {
    const rows = this.getManualMarginRows();
    if (rows.length === 0) return;

    this.useManualMargin = !this.useManualMargin;
    rows.forEach(row => this.onInputUpdate(row, null, true));
    this.updateMarginHeader();
  },

  updateMarginHeader: function() {
    const header = document.getElementById('calcMarginHeader');
    const badge = document.getElementById('calcMarginModeBadge');
    if (!header || !badge) return;

    const hasManual = this.getManualMarginRows().length > 0;
    header.classList.toggle('margin-toggleable', hasManual);
    badge.hidden = !hasManual;

    if (!hasManual) {
      header.removeAttribute('title');
      return;
    }

    badge.classList.toggle('bg-primary', this.useManualMargin);
    badge.classList.toggle('bg-secondary', !this.useManualMargin);
    badge.querySelector('.mode-label').textContent = this.useManualMargin ? 'Manual' : 'Auto';
    header.title = this.useManualMargin
      ? 'Showing your manual margin. Click to use the auto margin (category/qty).'
      : 'Showing the auto margin (category/qty). Click to use your manual margin.';
  },

  checkHighValueWarning: function(total) {
    if (total > 3000 && !this.toastShown) {
      const toastEl = document.getElementById('highValueToast');
      const toast = new bootstrap.Toast(toastEl);
      toast.show();
      this.toastShown = true; // Prevent spamming
      
      // Reset flag when toast is hidden
      toastEl.addEventListener('hidden.bs.toast', () => {
        this.toastShown = false;
      }, { once: true });
    }
  },

  populate: function(productInfo) {
    if (!productInfo || !productInfo.PartNumber) return;
    
    this.manualTierOverride = false; // Reset manual override for new products

    const tableBody = document.getElementById('quoteCalculatorBody');
    Array.from(tableBody.rows).forEach(row => delete row.dataset.manualMargin);
    this.useManualMargin = true;
    this.updateMarginHeader();

    const firstRow = tableBody.rows[0];
    const secondRow = tableBody.rows[1];

    const unitCost = toNumber(productInfo.UnitCost);
    const hasOrder = productInfo.Quantity !== undefined && productInfo.Price !== undefined;
    
    document.getElementById('calcCategorySelect').value =
      this.detectCategory(productInfo.PartNumber, productInfo.Description);
    this.updateTierButtons();

    // Populate Row 1
    const firstProdCell = firstRow.querySelector('[data-col="product"]');
    if (firstProdCell.tagName === 'INPUT') firstProdCell.value = productInfo.PartNumber;
    else firstProdCell.textContent = productInfo.PartNumber;
    
    firstRow.querySelector('[data-col="unitcost"]').textContent = unitCost.toFixed(2);
    firstRow.querySelector('[data-col="fbq"]').textContent = productInfo.FullBoxQty || 0;

    if (hasOrder) {
      firstRow.querySelector('[data-col="quantity"]').textContent = productInfo.Quantity;
      firstRow.querySelector('[data-col="price"]').textContent = toNumber(productInfo.Price).toFixed(2);
      this.onInputUpdate(firstRow, 'price'); // Override with historical price
    } else {
      ['quantity', 'price', 'ordertotal', 'margin', 'totalprofit'].forEach(c =>
        firstRow.querySelector(`[data-col="${c}"]`).textContent = ''
      );
    }

    // Populate Row 2
    secondRow.classList.add('placeholder-row');
    secondRow.querySelector('[data-col="product"]').textContent = productInfo.PartNumber;
    secondRow.querySelector('[data-col="unitcost"]').textContent = unitCost.toFixed(2);
    secondRow.querySelector('[data-col="fbq"]').textContent = productInfo.FullBoxQty || 0;
    
    secondRow.querySelector('[data-col="quantity"]').textContent = hasOrder ? productInfo.Quantity : '';
    secondRow.querySelector('[data-col="price"]').textContent = hasOrder ? toNumber(productInfo.Price).toFixed(2) : '';

    ['ordertotal', 'margin', 'totalprofit'].forEach(c =>
        secondRow.querySelector(`[data-col="${c}"]`).textContent = ''
    );
  },

  updatePriceDifferenceIndicator: function () {
    const tableBody = document.getElementById('quoteCalculatorBody');
    if (tableBody.rows.length < 2) return;

    const firstRow = tableBody.rows[0];
    const secondRow = tableBody.rows[1];
    const priceCellSecondRow = secondRow.querySelector('[data-col="price"]');

    const existingIndicator = priceCellSecondRow.querySelector('.price-diff-indicator');
    if (existingIndicator) existingIndicator.remove();

    const price1 = this.getNumeric(firstRow, 'price');
    const price2 = this.getNumeric(secondRow, 'price');

    if (price1 > 0 && price2 > 0 && price1 !== price2) {
      const diff = ((price2 - price1) / price1) * 100;
      const indicator = document.createElement('div');
      indicator.className = 'price-diff-indicator';
      const sign = diff > 0 ? '+' : '';
      indicator.textContent = `${sign}${diff.toFixed(1)}%`;
      indicator.style.color = diff > 0 ? 'green' : 'red';
      indicator.style.fontSize = '0.75rem';
      indicator.style.fontWeight = 'bold';
      indicator.style.textAlign = 'center';
      indicator.style.marginTop = '4px';
      priceCellSecondRow.appendChild(indicator);
    }
  },

  // --- Settings UI Logic ---
  renderSettingsModal: function() {
    const container = document.getElementById('marginSettingsFormContainer');
    if (!container) return;
    
    const field = (id, label, value, unit = '%') => `
      <div class="row g-2 align-items-center mb-2">
        <label class="col-8" for="${id}">${label}</label>
        <div class="col-4">
          <div class="input-group input-group-sm">
            <input type="number" class="form-control" id="${id}" value="${value}" min="0" max="99" step="any">
            <span class="input-group-text bg-light">${unit}</span>
          </div>
        </div>
      </div>`;
    const heading = text => `<h6 class="mt-3 mb-2 text-dark border-bottom pb-1">${text}</h6>`;

    let html = heading('Pricing Rules')
      + field('set_rule_ltbMarkup', 'LTB markup over B2C FB (HB is half of it)', this.rules.ltbMarkup)
      + field('set_rule_b2bDiscount', 'B2B discount off B2C (except dispensers)', this.rules.b2bDiscount)
      + field('set_rule_dispenserBulkQty', 'Dispenser bulk quantity (no LTB markup below it)', this.rules.dispenserBulkQty, 'qty')
      + field('set_rule_dispenserBulkDiscount', 'Dispenser bulk discount', this.rules.dispenserBulkDiscount)
      + field('set_rule_dispenserB2bDiscount', 'Dispenser B2B discount off B2C', this.rules.dispenserB2bDiscount);

    for (const [group, keys] of Object.entries(this.getCategoryGroups())) {
      html += heading(`${group.replace('&', '&amp;')}: Target FB Margin`);
      html += keys.map(key => {
        const { label, parts, targetMargin } = this.categories[key];
        return field(`set_cat_${key}`, parts ? `${label} (${parts})` : label, targetMargin);
      }).join('');
    }
    container.innerHTML = html;
  },

  saveSettings: function() {
    // Blank or out-of-range entries keep the current value (a 100% margin has no price)
    const read = (id, current) => {
      const value = parseFloat(document.getElementById(id).value);
      return value >= 0 && value < 100 ? value : current;
    };

    for (const rule of Object.keys(this.rules)) {
      this.rules[rule] = read(`set_rule_${rule}`, this.rules[rule]);
    }
    for (const [key, category] of Object.entries(this.categories)) {
      category.targetMargin = read(`set_cat_${key}`, category.targetMargin);
    }
    this.renderCategoryOptions(); // Option labels show the targets
    this.recalculateAllRows();
  }
};

// Initialize listeners on load
document.addEventListener('DOMContentLoaded', () => {
  quoteCalculator.init();
});

// Expose globally
window.quoteCalculator = quoteCalculator;