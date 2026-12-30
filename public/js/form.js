/* ==========================================================================
   Yamuna Krupa CHS — membership form
   Repeating family / vehicle rows, live counts and limits, and photo previews
   with client-side type and size checks (the server validates again by magic
   bytes and size). All text comes from data-* attributes or static messages.
   ========================================================================== */
(function () {
  'use strict';

  const form = document.querySelector('[data-member-form]');
  if (!form) return;

  const maxFamily = Number.parseInt(form.dataset.maxFamily, 10) || 10;
  const maxVehicles = Number.parseInt(form.dataset.maxVehicles, 10) || 10;
  const maxImageMb = Number.parseInt(form.dataset.maxImageMb, 10) || 3;
  const maxImageBytes = maxImageMb * 1024 * 1024;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const objectUrls = new WeakMap();

  const familyList = form.querySelector('[data-family-list]');
  const familyTemplate = document.getElementById('family-row-template');
  const familyEmpty = form.querySelector('[data-family-empty]');
  const addFamilyButton = form.querySelector('[data-add-family]');
  const familyCount = form.querySelector('[data-family-count]');
  const familyLimitNote = form.querySelector('[data-family-limit-note]');

  const vehicleList = form.querySelector('[data-vehicle-list]');
  const vehicleTemplate = document.getElementById('vehicle-row-template');
  const vehicleEmpty = form.querySelector('[data-vehicle-empty]');
  const addVehicleButton = form.querySelector('[data-add-vehicle]');
  const vehicleCount = form.querySelector('[data-vehicle-count]');
  const vehicleLimitNote = form.querySelector('[data-vehicle-limit-note]');

  const errorSummary = document.querySelector('[data-error-summary]');
  if (errorSummary) {
    if (typeof errorSummary.scrollIntoView === 'function') {
      errorSummary.scrollIntoView({ block: 'center', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    }
    errorSummary.focus({ preventScroll: true });
  }

  function showToast(message) {
    if (typeof window.gsToast === 'function') window.gsToast(message, 3200);
  }

  function closestFromEvent(event, selector) {
    const target = event.target;
    return target instanceof Element ? target.closest(selector) : null;
  }

  function setHidden(element, hidden) {
    if (element) element.hidden = hidden;
  }

  function instantiate(template, index) {
    const holder = document.createElement('template');
    holder.innerHTML = template.innerHTML.replace(/__INDEX__/g, String(index));
    return holder.content;
  }

  // -------------------------------------------------------------------------
  // Photo helpers
  // -------------------------------------------------------------------------
  function revokeUploader(uploader) {
    const url = objectUrls.get(uploader);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrls.delete(uploader);
    }
  }

  function showPreview(uploader, src) {
    const image = uploader.querySelector('[data-photo-image]');
    const placeholder = uploader.querySelector('[data-photo-placeholder]');
    if (!image) return;
    if (src) {
      image.src = src;
      image.hidden = false;
      if (placeholder) placeholder.hidden = true;
    } else {
      image.removeAttribute('src');
      image.hidden = true;
      if (placeholder) placeholder.hidden = false;
    }
  }

  function setPhotoText(uploader, buttonText, filename) {
    const buttonTextEl = uploader.querySelector('[data-photo-button-text]');
    if (buttonTextEl && buttonText != null) buttonTextEl.textContent = buttonText;
    const filenameEl = uploader.querySelector('[data-photo-filename]');
    if (filenameEl && filename != null) filenameEl.textContent = filename;
  }

  function clearPhotoError(uploader) {
    uploader.classList.remove('has-error');
    const error = uploader.querySelector('[data-photo-error]');
    if (error) error.remove();
  }

  function showPhotoError(uploader, message) {
    uploader.classList.add('has-error');
    let error = uploader.querySelector('[data-photo-error]');
    if (!error) {
      error = document.createElement('p');
      error.className = 'field-error photo-error';
      error.setAttribute('data-photo-error', '');
      error.setAttribute('role', 'alert');
      const controls = uploader.querySelector('.photo-controls');
      if (controls) controls.appendChild(error);
      else uploader.appendChild(error);
    }
    error.textContent = message;
  }

  function syncFamilyRemoveField(uploader) {
    const checkbox = uploader.querySelector('[data-remove-photo-checkbox]');
    const field = uploader.querySelector('[data-remove-photo-field]');
    if (!field) return;
    field.value = checkbox && checkbox.checked ? '1' : '0';
  }

  function handlePhotoChange(input) {
    const uploader = input.closest('[data-photo-uploader]');
    if (!uploader) return;
    const file = input.files && input.files[0];
    if (!file) return;

    clearPhotoError(uploader);

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    const nameLooksRight = /\.(jpe?g|png|webp)$/i.test(file.name || '');
    const typeIsRight = file.type ? allowedTypes.includes(file.type.toLowerCase()) : nameLooksRight;

    if (!typeIsRight) {
      input.value = '';
      showPhotoError(uploader, 'Choose a JPG, PNG or WebP image.');
      showToast('That file type isn’t supported. Use a JPG, PNG or WebP photo.');
      return;
    }

    if (file.size > maxImageBytes) {
      input.value = '';
      showPhotoError(uploader, `Photo must be ${maxImageMb} MB or smaller.`);
      showToast(`That photo is larger than ${maxImageMb} MB.`);
      return;
    }

    // Choosing a new photo replaces any earlier decision to remove the old one.
    const ownerRemove = uploader.querySelector('[data-remove-photo]');
    if (ownerRemove && ownerRemove.checked) ownerRemove.checked = false;
    const familyRemove = uploader.querySelector('[data-remove-photo-checkbox]');
    if (familyRemove && familyRemove.checked) {
      familyRemove.checked = false;
      syncFamilyRemoveField(uploader);
    }

    revokeUploader(uploader);
    const url = URL.createObjectURL(file);
    objectUrls.set(uploader, url);
    showPreview(uploader, url);

    const isOwner = Boolean(uploader.querySelector('[data-photo-filename]'));
    setPhotoText(uploader, isOwner ? 'Change photo' : 'Change', isOwner ? file.name : null);
  }

  function handleOwnerRemove(checkbox) {
    const uploader = checkbox.closest('[data-photo-uploader]');
    if (!uploader) return;
    const input = uploader.querySelector('[data-photo-input]');
    const existingSrc = uploader.dataset.existingSrc || '';

    clearPhotoError(uploader);
    revokeUploader(uploader);
    if (input) input.value = '';

    if (checkbox.checked) {
      showPreview(uploader, '');
      setPhotoText(uploader, 'Choose photo', 'Current photo will be removed when you save.');
    } else {
      showPreview(uploader, existingSrc);
      setPhotoText(
        uploader,
        existingSrc ? 'Replace photo' : 'Choose photo',
        existingSrc ? 'Current photo on file' : 'No photo selected',
      );
    }
  }

  function handleFamilyRemove(checkbox) {
    const uploader = checkbox.closest('[data-photo-uploader]');
    if (!uploader) return;
    const input = uploader.querySelector('[data-photo-input]');
    const existingSrc = uploader.dataset.existingSrc || '';

    clearPhotoError(uploader);
    revokeUploader(uploader);
    if (input) input.value = '';
    syncFamilyRemoveField(uploader);

    if (checkbox.checked) {
      showPreview(uploader, '');
      setPhotoText(uploader, 'Add photo', null);
    } else {
      showPreview(uploader, existingSrc);
      setPhotoText(uploader, existingSrc ? 'Change' : 'Add photo', null);
    }
  }

  function initUploader(uploader) {
    const image = uploader.querySelector('[data-photo-image]');
    const src = image ? image.getAttribute('src') : '';
    if (src) uploader.dataset.existingSrc = src;
  }

  // -------------------------------------------------------------------------
  // Family rows
  // -------------------------------------------------------------------------
  function familyRows() {
    return familyList ? Array.from(familyList.querySelectorAll('[data-family-row]')) : [];
  }

  function syncFamily() {
    if (!familyList) return;
    const rows = familyRows();

    rows.forEach((row, index) => {
      const position = index + 1;

      const positionLabel = row.querySelector('[data-row-position]');
      if (positionLabel) positionLabel.textContent = String(position);

      const removeButton = row.querySelector('[data-remove-family]');
      if (removeButton) removeButton.setAttribute('aria-label', `Remove family member ${position}`);

      row.querySelectorAll('[data-photo-input]').forEach((input) => {
        input.name = `familyPhoto_${index}`;
        input.setAttribute('aria-label', `Photo for family member ${position}`);
      });
    });

    if (familyCount) familyCount.textContent = String(rows.length);
    setHidden(familyEmpty, rows.length > 0);

    const atLimit = rows.length >= maxFamily;
    if (addFamilyButton) addFamilyButton.disabled = atLimit;
    if (familyLimitNote) {
      familyLimitNote.classList.toggle('is-limit', atLimit);
      familyLimitNote.textContent = atLimit
        ? `You’ve reached the limit of ${maxFamily} family members.`
        : `Blank rows are ignored. Up to ${maxFamily} people can be added.`;
    }
  }

  function addFamilyRow() {
    if (!familyList || !familyTemplate) return;
    if (familyRows().length >= maxFamily) return;

    const index = familyRows().length;
    familyList.appendChild(instantiate(familyTemplate, index));

    const rows = familyRows();
    const newRow = rows[rows.length - 1];
    syncFamily();

    const firstName = newRow ? newRow.querySelector('input[name="familyName[]"]') : null;
    if (firstName) firstName.focus({ preventScroll: true });
    if (newRow && typeof newRow.scrollIntoView === 'function') {
      newRow.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    }
  }

  function removeFamilyRow(button) {
    const row = button.closest('[data-family-row]');
    if (!row) return;

    const rows = familyRows();
    const index = rows.indexOf(row);
    row.querySelectorAll('[data-photo-uploader]').forEach(revokeUploader);
    row.remove();
    syncFamily();

    const remaining = familyRows();
    const nextRow = remaining[Math.min(index, remaining.length - 1)];
    const nextFocus = nextRow ? nextRow.querySelector('[data-remove-family]') : addFamilyButton;
    if (nextFocus) nextFocus.focus();
  }

  // -------------------------------------------------------------------------
  // Vehicle rows
  // -------------------------------------------------------------------------
  function vehicleRows() {
    return vehicleList ? Array.from(vehicleList.querySelectorAll('[data-vehicle-row]')) : [];
  }

  function syncVehicles() {
    if (!vehicleList) return;
    const rows = vehicleRows();

    rows.forEach((row, index) => {
      const position = index + 1;

      const positionLabel = row.querySelector('[data-row-position]');
      if (positionLabel) positionLabel.textContent = String(position);

      const removeButton = row.querySelector('[data-remove-vehicle]');
      if (removeButton) removeButton.setAttribute('aria-label', `Remove vehicle ${position}`);
    });

    if (vehicleCount) vehicleCount.textContent = String(rows.length);
    setHidden(vehicleEmpty, rows.length > 0);

    const atLimit = rows.length >= maxVehicles;
    if (addVehicleButton) addVehicleButton.disabled = atLimit;
    if (vehicleLimitNote) {
      vehicleLimitNote.classList.toggle('is-limit', atLimit);
      vehicleLimitNote.textContent = atLimit
        ? `You’ve reached the limit of ${maxVehicles} vehicles.`
        : `Up to ${maxVehicles} vehicles can be added.`;
    }
  }

  function addVehicleRow() {
    if (!vehicleList || !vehicleTemplate) return;
    if (vehicleRows().length >= maxVehicles) return;

    const index = vehicleRows().length;
    vehicleList.appendChild(instantiate(vehicleTemplate, index));

    const rows = vehicleRows();
    const newRow = rows[rows.length - 1];
    syncVehicles();

    const modelInput = newRow ? newRow.querySelector('input[name="vehicleModel[]"]') : null;
    if (modelInput) modelInput.focus({ preventScroll: true });
    if (newRow && typeof newRow.scrollIntoView === 'function') {
      newRow.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    }
  }

  function removeVehicleRow(button) {
    const row = button.closest('[data-vehicle-row]');
    if (!row) return;

    const rows = vehicleRows();
    const index = rows.indexOf(row);
    row.remove();
    syncVehicles();

    const remaining = vehicleRows();
    const nextRow = remaining[Math.min(index, remaining.length - 1)];
    const nextFocus = nextRow ? nextRow.querySelector('[data-remove-vehicle]') : addVehicleButton;
    if (nextFocus) nextFocus.focus();
  }

  // -------------------------------------------------------------------------
  // Events (delegated so freshly added rows behave identically)
  // -------------------------------------------------------------------------
  form.addEventListener('click', (event) => {
    const addFamily = closestFromEvent(event, '[data-add-family]');
    if (addFamily) {
      event.preventDefault();
      addFamilyRow();
      return;
    }

    const addVehicle = closestFromEvent(event, '[data-add-vehicle]');
    if (addVehicle) {
      event.preventDefault();
      addVehicleRow();
      return;
    }

    const removeFamily = closestFromEvent(event, '[data-remove-family]');
    if (removeFamily) {
      event.preventDefault();
      removeFamilyRow(removeFamily);
      return;
    }

    const removeVehicle = closestFromEvent(event, '[data-remove-vehicle]');
    if (removeVehicle) {
      event.preventDefault();
      removeVehicleRow(removeVehicle);
    }
  });

  form.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.matches('[data-photo-input]')) {
      handlePhotoChange(target);
      return;
    }
    if (target.matches('[data-remove-photo]')) {
      handleOwnerRemove(target);
      return;
    }
    if (target.matches('[data-remove-photo-checkbox]')) {
      handleFamilyRemove(target);
    }
  });

  form.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.classList.contains('input-uppercase')) return;
    const upper = target.value.toUpperCase();
    if (upper === target.value) return;

    const start = target.selectionStart;
    const end = target.selectionEnd;
    target.value = upper;
    if (typeof start === 'number' && typeof end === 'number') {
      try {
        target.setSelectionRange(start, end);
      } catch (error) {
        // Some input types do not expose selection ranges; the value is still updated.
      }
    }
  });

  // -------------------------------------------------------------------------
  // Unit type (Flat / Shop) + Wing + Unit number live sync
  // -------------------------------------------------------------------------
  const unitTypeSelect = form.querySelector('[data-unit-type-select]');
  const wingField = form.querySelector('[data-wing-field]');
  const wingSelect = form.querySelector('[data-flat-wing]');
  const flatLabel = form.querySelector('[data-flat-number-label]');
  const selfOccupiedYes = form.querySelector('[data-self-occupied-yes]');
  const selfOccupiedHint = form.querySelector('#selfOccupied-hint');
  const flatNumberInput = form.querySelector('[data-flat-number]');
  const flatCombinedInput = form.querySelector('[data-flat-combined]');
  const flatUserIdPreview = form.querySelector('[data-flat-userid]');
  const flatDisplayPreview = form.querySelector('[data-flat-display]');

  function syncUnitType() {
    const isShop = Boolean(unitTypeSelect && unitTypeSelect.value === 'shop');
    if (wingField) wingField.hidden = isShop;
    if (wingSelect) {
      wingSelect.disabled = isShop;
      wingSelect.required = !isShop;
      if (isShop) wingSelect.value = '';
    }
    if (flatLabel) flatLabel.textContent = isShop ? 'Shop number' : 'Flat number';
    if (selfOccupiedYes) selfOccupiedYes.textContent = isShop ? 'Yes, self-used' : 'Yes, we live here';
    if (selfOccupiedHint) {
      selfOccupiedHint.textContent = isShop
        ? 'Choose “No” if the shop is rented out and you are the registered member.'
        : 'Choose “No” if the flat is let out and you are the registered member.';
    }
    if (flatNumberInput) flatNumberInput.placeholder = isShop ? 'e.g. Shop-1' : 'e.g. 202';
    syncFlatFields();
  }

  function syncFlatFields() {
    if (!flatNumberInput) return;
    const isShop = Boolean(unitTypeSelect && unitTypeSelect.value === 'shop');
    const wing = isShop || !wingSelect ? '' : wingSelect.value.trim().toUpperCase();
    const num = flatNumberInput.value.trim().toUpperCase();
    const compactNum = num.replace(/[^A-Z0-9]/g, '');
    if (flatCombinedInput) {
      flatCombinedInput.value = wing && num ? `${wing}-${num}` : num;
    }
    if (flatUserIdPreview) {
      if (isShop) {
        flatUserIdPreview.textContent = compactNum || 'SHOP1';
      } else {
        flatUserIdPreview.textContent = wing && compactNum ? `${wing}${compactNum}` : 'A202';
      }
    }
    if (flatDisplayPreview) {
      if (isShop) {
        flatDisplayPreview.textContent = num || 'SHOP-1';
      } else {
        flatDisplayPreview.textContent = wing && num ? `${wing}-${num}` : 'A-202';
      }
    }
  }

  if (unitTypeSelect) unitTypeSelect.addEventListener('change', syncUnitType);
  if (wingSelect) wingSelect.addEventListener('change', syncFlatFields);
  if (flatNumberInput) flatNumberInput.addEventListener('input', syncFlatFields);
  syncUnitType();

  // -------------------------------------------------------------------------
  // Initial sync
  // -------------------------------------------------------------------------
  form.querySelectorAll('[data-photo-uploader]').forEach(initUploader);
  form.querySelectorAll('[data-remove-photo-checkbox]').forEach((checkbox) => {
    const uploader = checkbox.closest('[data-photo-uploader]');
    if (uploader) syncFamilyRemoveField(uploader);
  });
  syncFamily();
  syncVehicles();

  window.addEventListener('pagehide', () => {
    form.querySelectorAll('[data-photo-uploader]').forEach(revokeUploader);
  });
})();
