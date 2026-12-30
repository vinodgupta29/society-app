/* ==========================================================================
   Yamuna Krupa CHS — shared interactions
   Header state, nested mobile navigation, auto-submit filters, instant
   directory search and copy-link. No inline handlers: every listener is
   attached here so the CSP can stay strict.
   ========================================================================== */
(function () {
  'use strict';

  // -------------------------------------------------------------------------
  // Toast
  // -------------------------------------------------------------------------
  const toast = document.querySelector('[data-toast]');
  let toastTimer = null;
  let toastHideTimer = null;

  function showToast(message, duration = 2600) {
    if (!toast || !message) return;
    window.clearTimeout(toastTimer);
    window.clearTimeout(toastHideTimer);
    toast.textContent = message;
    toast.hidden = false;
    window.requestAnimationFrame(() => toast.classList.add('is-visible'));
    toastTimer = window.setTimeout(() => {
      toast.classList.remove('is-visible');
      toastHideTimer = window.setTimeout(() => {
        toast.hidden = true;
      }, 240);
    }, duration);
  }

  window.gsToast = showToast;

  // -------------------------------------------------------------------------
  // Header shadow on scroll
  // -------------------------------------------------------------------------
  const header = document.querySelector('[data-header]');
  if (header) {
    const syncHeader = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
    syncHeader();
    window.addEventListener('scroll', syncHeader, { passive: true });
  }

  // -------------------------------------------------------------------------
  // Mobile navigation + nested submenus
  // -------------------------------------------------------------------------
  const nav = document.querySelector('[data-nav]');
  const navToggle = document.querySelector('[data-nav-toggle]');
  const navScrim = document.querySelector('[data-nav-close]');
  const navLabel = navToggle ? navToggle.querySelector('.sr-only') : null;
  const mobileQuery = window.matchMedia('(max-width: 960px)');
  const submenus = Array.from(document.querySelectorAll('[data-submenu]'));

  function setSubmenu(item, open) {
    if (!item) return;
    item.classList.toggle('is-open', open);
    const button = item.querySelector('.submenu-toggle');
    if (button) button.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function closeSubmenus(except) {
    submenus.forEach((item) => {
      if (item !== except) setSubmenu(item, false);
    });
  }

  function setNav(open) {
    if (!nav || !navToggle) return;
    nav.classList.toggle('is-open', open);
    navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (navLabel) navLabel.textContent = open ? 'Close menu' : 'Open menu';
    document.body.classList.toggle('nav-open', open);
    if (navScrim) navScrim.classList.toggle('is-visible', open);
    if (!open) closeSubmenus();
  }

  if (nav && navToggle) {
    navToggle.addEventListener('click', () => {
      setNav(!nav.classList.contains('is-open'));
    });
  }

  if (navScrim) {
    navScrim.addEventListener('click', () => setNav(false));
  }

  submenus.forEach((item) => {
    const button = item.querySelector('.submenu-toggle');
    if (button) {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const willOpen = !item.classList.contains('is-open');
        closeSubmenus(item);
        setSubmenu(item, willOpen);
      });
    }

    item.querySelectorAll('.submenu a').forEach((link) => {
      link.addEventListener('click', () => {
        if (mobileQuery.matches) setNav(false);
        else setSubmenu(item, false);
      });
    });
  });

  if (nav) {
    nav.querySelectorAll('.nav-link:not(.submenu-toggle)').forEach((link) => {
      link.addEventListener('click', () => {
        if (mobileQuery.matches) setNav(false);
      });
    });
  }

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('[data-submenu]')) {
      closeSubmenus();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;

    if (nav && nav.classList.contains('is-open')) {
      setNav(false);
      if (navToggle) navToggle.focus();
      return;
    }

    const openItem = submenus.find((item) => item.classList.contains('is-open'));
    if (openItem) {
      const button = openItem.querySelector('.submenu-toggle');
      setSubmenu(openItem, false);
      if (button) button.focus();
    }
  });

  const handleBreakpointChange = (event) => {
    if (!event.matches) setNav(false);
  };
  if (typeof mobileQuery.addEventListener === 'function') {
    mobileQuery.addEventListener('change', handleBreakpointChange);
  } else if (typeof mobileQuery.addListener === 'function') {
    mobileQuery.addListener(handleBreakpointChange);
  }

  // -------------------------------------------------------------------------
  // Directory filters submit on change
  // -------------------------------------------------------------------------
  document.querySelectorAll('[data-auto-submit]').forEach((field) => {
    field.addEventListener('change', () => {
      const form = field.form;
      if (!form) return;
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.submit();
    });
  });

  // -------------------------------------------------------------------------
  // Instant directory search
  // -------------------------------------------------------------------------
  // The search form still works as a normal GET form without JavaScript.
  // With JavaScript, typing (or changing a filter) fetches the same URL and
  // swaps only the results + active-filter chips, so results appear as you
  // type without losing focus or reloading the page.
  const directoryForm = document.querySelector('[data-directory-search]');
  const directoryResults = document.querySelector('[data-directory-results]');
  const activeFilters = document.querySelector('[data-active-filters]');
  const clearFiltersLink = document.querySelector('[data-clear-filters]');

  if (directoryForm && directoryResults) {
    const instantSearchInput = directoryForm.querySelector('[data-instant-search]');
    let searchTimer = null;
    let activeController = null;

    function directoryUrl() {
      const params = new URLSearchParams();
      const data = new FormData(directoryForm);
      for (const [key, value] of data.entries()) {
        const text = String(value).trim();
        if (text) params.append(key, text);
      }
      const query = params.toString();
      const action = directoryForm.getAttribute('action') || window.location.pathname;
      return query ? `${action}?${query}` : action;
    }

    async function refreshDirectory(url) {
      if (activeController) activeController.abort();
      const controller = new AbortController();
      activeController = controller;
      directoryResults.classList.add('is-loading');
      directoryResults.setAttribute('aria-busy', 'true');

      try {
        const response = await fetch(url, {
          headers: {
            Accept: 'text/html',
            'X-Requested-With': 'instant-search',
          },
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Directory request failed (${response.status})`);
        const html = await response.text();
        if (controller !== activeController) return;

        const doc = new DOMParser().parseFromString(html, 'text/html');
        const nextResults = doc.querySelector('[data-directory-results]');
        if (!nextResults) throw new Error('Directory results region missing');

        directoryResults.innerHTML = nextResults.innerHTML;

        const nextFilters = doc.querySelector('[data-active-filters]');
        if (activeFilters && nextFilters) {
          activeFilters.innerHTML = nextFilters.innerHTML;
          activeFilters.hidden = nextFilters.hidden;
        }
        if (clearFiltersLink) {
          const nextClear = doc.querySelector('[data-clear-filters]');
          clearFiltersLink.hidden = !nextClear || nextClear.hidden;
        }

        window.history.replaceState({}, '', url);
      } catch (error) {
        if (error && error.name === 'AbortError') return;
        if (controller !== activeController) return;
        // Fall back to a normal page load if the fetch failed.
        window.location.assign(url);
      } finally {
        if (controller === activeController) {
          directoryResults.classList.remove('is-loading');
          directoryResults.removeAttribute('aria-busy');
          activeController = null;
        }
      }
    }

    function runInstantSearch() {
      window.clearTimeout(searchTimer);
      searchTimer = null;
      refreshDirectory(directoryUrl());
    }

    if (instantSearchInput) {
      const scheduleSearch = () => {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => {
          searchTimer = null;
          refreshDirectory(directoryUrl());
        }, 140);
      };
      instantSearchInput.addEventListener('input', scheduleSearch);
      instantSearchInput.addEventListener('search', scheduleSearch);
    }

    directoryForm.addEventListener('submit', (event) => {
      event.preventDefault();
      runInstantSearch();
    });

    // Switch Grid / List view in place without refreshing the entire page.
    directoryResults.addEventListener('click', (event) => {
      if (!(event.target instanceof Element)) return;
      const viewLink = event.target.closest('.view-switch-btn');
      if (!viewLink) return;
      const href = viewLink.getAttribute('href');
      if (!href) return;
      event.preventDefault();

      // Keep the hidden view input in sync so future searches preserve it.
      const parsed = new URL(href, window.location.origin);
      const nextView = parsed.searchParams.get('view');
      let viewInput = directoryForm.querySelector('input[name="view"]');
      if (nextView === 'list') {
        if (!viewInput) {
          viewInput = document.createElement('input');
          viewInput.type = 'hidden';
          viewInput.name = 'view';
          directoryForm.appendChild(viewInput);
        }
        viewInput.value = 'list';
      } else if (viewInput) {
        viewInput.remove();
      }

      refreshDirectory(href);
    });
  }

  // -------------------------------------------------------------------------
  // Joint owner checkbox toggle on member form
  // -------------------------------------------------------------------------
  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.matches('[data-joint-owner-toggle]')) return;
    const fields = document.querySelector('[data-joint-owner-fields]');
    if (!fields) return;
    fields.hidden = !target.checked;
  });

  // -------------------------------------------------------------------------
  // Whole-card navigation for compact member tiles
  // -------------------------------------------------------------------------
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('a, button, input, label, select, textarea')) return;
    const card = target.closest('[data-member-href]');
    if (!card) return;
    const href = card.getAttribute('data-member-href');
    if (href) window.location.assign(href);
  });

  // -------------------------------------------------------------------------
  // Bulk select / delete checkboxes in member directory (admin)
  // -------------------------------------------------------------------------
  function syncBulkDeleteState(container) {
    const form = container.querySelector('[data-bulk-delete-form]');
    if (!form) return;
    const selectAll = form.querySelector('[data-select-all-members]');
    const boxes = Array.from(form.querySelectorAll('[data-member-checkbox]'));
    const countEl = form.querySelector('[data-selected-count]');
    const deleteBtn = form.querySelector('[data-bulk-delete-btn]');
    const checkedCount = boxes.filter((box) => box.checked).length;

    if (countEl) countEl.textContent = String(checkedCount);
    if (deleteBtn) deleteBtn.disabled = checkedCount === 0;
    if (selectAll) {
      selectAll.checked = boxes.length > 0 && checkedCount === boxes.length;
      selectAll.indeterminate = checkedCount > 0 && checkedCount < boxes.length;
    }
  }

  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (!target.matches('[data-select-all-members], [data-member-checkbox]')) return;
    const form = target.closest('[data-bulk-delete-form]');
    if (!form) return;
    if (target.matches('[data-select-all-members]')) {
      form.querySelectorAll('[data-member-checkbox]').forEach((box) => {
        box.checked = target.checked;
      });
    }
    syncBulkDeleteState(document);
  });

  // -------------------------------------------------------------------------
  // Confirm destructive form submissions without inline handlers
  // -------------------------------------------------------------------------
  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const message = form.getAttribute('data-confirm');
    if (message && !window.confirm(message)) {
      event.preventDefault();
    }
  });

  // -------------------------------------------------------------------------
  // Copy the personal update link on the profile page
  // -------------------------------------------------------------------------
  const copyButton = document.querySelector('[data-copy-update-link]');
  const updateLinkInput = document.querySelector('[data-update-link]');
  const copyButtonText = copyButton ? copyButton.querySelector('[data-copy-text]') : null;

  function absoluteUrl(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    if (/^https?:\/\//i.test(text)) return text;
    if (text.startsWith('/')) return window.location.origin + text;
    return `${window.location.origin}/${text}`;
  }

  async function copyToClipboard(input) {
    const value = input.value;
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch (error) {
        // Permission denied or document not focused — try the legacy path.
      }
    }
    try {
      input.focus();
      input.select();
      input.setSelectionRange(0, value.length);
      return document.execCommand('copy');
    } catch (error) {
      return false;
    }
  }

  if (updateLinkInput) {
    updateLinkInput.value = absoluteUrl(updateLinkInput.value);
    const selectLink = () => updateLinkInput.select();
    updateLinkInput.addEventListener('focus', selectLink);
    updateLinkInput.addEventListener('click', selectLink);
  }

  if (copyButton && updateLinkInput) {
    let resetTimer = null;

    copyButton.addEventListener('click', async () => {
      updateLinkInput.value = absoluteUrl(updateLinkInput.value);
      const copied = await copyToClipboard(updateLinkInput);

      if (copied) {
        if (copyButtonText) copyButtonText.textContent = 'Copied!';
        copyButton.classList.add('is-copied');
        showToast('Update link copied to clipboard');
        window.clearTimeout(resetTimer);
        resetTimer = window.setTimeout(() => {
          if (copyButtonText) copyButtonText.textContent = 'Copy';
          copyButton.classList.remove('is-copied');
        }, 2200);
        updateLinkInput.select();
      } else {
        updateLinkInput.focus();
        updateLinkInput.select();
        showToast('Press Ctrl+C (or ⌘+C) to copy the selected link', 3600);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Admin Parking: vehicle info tooltips (i) via delegation
  // -------------------------------------------------------------------------
  function closeInfoTooltips(except) {
    document.querySelectorAll('[data-info-tooltip]').forEach((wrap) => {
      if (wrap === except) return;
      const trigger = wrap.querySelector('[data-info-trigger]');
      const panel = wrap.querySelector('[data-info-panel]');
      if (panel) panel.hidden = true;
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    });
  }

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const trigger = target.closest('[data-info-trigger]');
    if (trigger) {
      event.stopPropagation();
      const wrap = trigger.closest('[data-info-tooltip]');
      const panel = wrap ? wrap.querySelector('[data-info-panel]') : null;
      if (!wrap || !panel) return;
      const willOpen = panel.hidden;
      closeInfoTooltips(willOpen ? wrap : null);
      panel.hidden = !willOpen;
      trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      return;
    }

    const closeBtn = target.closest('[data-info-close]');
    if (closeBtn) {
      const wrap = closeBtn.closest('[data-info-tooltip]');
      const triggerEl = wrap ? wrap.querySelector('[data-info-trigger]') : null;
      const panel = wrap ? wrap.querySelector('[data-info-panel]') : null;
      if (panel) panel.hidden = true;
      if (triggerEl) {
        triggerEl.setAttribute('aria-expanded', 'false');
        triggerEl.focus();
      }
      return;
    }

    if (!target.closest('[data-info-tooltip]')) {
      closeInfoTooltips(null);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeInfoTooltips(null);
  });

  // -------------------------------------------------------------------------
  // In-place parking filter (non-occupancy checkbox & search)
  // -------------------------------------------------------------------------
  const parkingFilterForm = document.querySelector('[data-parking-filter]');
  const parkingResults = document.querySelector('[data-parking-results]');
  const parkingClearLink = document.querySelector('[data-parking-clear]');

  if (parkingFilterForm && parkingResults) {
    let parkingController = null;
    let parkingTimer = null;

    function parkingUrl() {
      const params = new URLSearchParams();
      const data = new FormData(parkingFilterForm);
      for (const [key, value] of data.entries()) {
        const text = String(value).trim();
        if (text) params.append(key, text);
      }
      const query = params.toString();
      const action = parkingFilterForm.getAttribute('action') || window.location.pathname;
      return query ? `${action}?${query}` : action;
    }

    async function refreshParking(url) {
      if (parkingController) parkingController.abort();
      const controller = new AbortController();
      parkingController = controller;
      parkingResults.classList.add('is-loading');

      try {
        const response = await fetch(url, {
          headers: { Accept: 'text/html' },
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Parking filter failed');
        const html = await response.text();
        if (controller !== parkingController) return;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const nextResults = doc.querySelector('[data-parking-results]');
        if (nextResults) parkingResults.innerHTML = nextResults.innerHTML;
        if (parkingClearLink) {
          const nextClear = doc.querySelector('[data-parking-clear]');
          parkingClearLink.hidden = !nextClear || nextClear.hidden;
        }
        window.history.replaceState({}, '', url);
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        window.location.assign(url);
      } finally {
        if (controller === parkingController) {
          parkingResults.classList.remove('is-loading');
          parkingController = null;
        }
      }
    }

    parkingFilterForm.addEventListener('change', (event) => {
      if (event.target && event.target.matches('[data-parking-toggle]')) {
        refreshParking(parkingUrl());
      }
    });

    const parkingSearchInput = parkingFilterForm.querySelector('input[name="q"]');
    if (parkingSearchInput) {
      parkingSearchInput.addEventListener('input', () => {
        window.clearTimeout(parkingTimer);
        parkingTimer = window.setTimeout(() => refreshParking(parkingUrl()), 180);
      });
    }

    parkingFilterForm.addEventListener('submit', (event) => {
      event.preventDefault();
      refreshParking(parkingUrl());
    });
  }

  document.addEventListener('click', (event) => {
    const addBtn = event.target instanceof Element ? event.target.closest('[data-parking-add-row]') : null;
    if (addBtn) {
      const form = addBtn.closest('[data-parking-bulk-save]');
      const list = form ? form.querySelector('[data-parking-vehicle-list]') : null;
      if (!list) return;
      const count = list.querySelectorAll('[data-parking-vehicle-row]').length + 1;
      const card = document.createElement('div');
      card.className = 'parking-vehicle-card';
      card.setAttribute('data-parking-vehicle-row', '');
      card.innerHTML = `
        <div class="parking-vehicle-card-head">
          <span class="parking-vehicle-badge" data-parking-vlabel>Vehicle ${count}</span>
          <button class="btn btn-ghost btn-sm parking-delete-btn parking-compact-btn" type="button" data-parking-remove-row aria-label="Remove vehicle" title="Remove">
            <svg class="icon icon--sm" aria-hidden="true"><use href="/icons.svg#i-trash"></use></svg>
          </button>
        </div>
        <div class="parking-vehicle-controls">
          <div class="parking-field parking-field--type">
            <label>Type</label>
            <select name="type[]">
              <option value="2W">2W</option>
              <option value="4W" selected>4W</option>
            </select>
          </div>
          <div class="parking-field parking-field--num">
            <label>Vehicle no.</label>
            <input name="number[]" type="text" maxlength="16" size="14" placeholder="MH43 AB 1234" required>
          </div>
          <div class="parking-field parking-field--model">
            <label>Model</label>
            <input name="model[]" type="text" maxlength="60" placeholder="Optional">
          </div>
        </div>
      `;
      list.appendChild(card);
      const firstInput = card.querySelector('input[name="number[]"]');
      if (firstInput) firstInput.focus();
      return;
    }

    const removeBtn = event.target instanceof Element ? event.target.closest('[data-parking-remove-row]') : null;
    if (removeBtn) {
      const row = removeBtn.closest('[data-parking-vehicle-row]');
      const list = removeBtn.closest('[data-parking-vehicle-list]');
      if (row) row.remove();
      if (list) {
        list.querySelectorAll('[data-parking-vlabel]').forEach((label, idx) => {
          label.textContent = `Vehicle ${idx + 1}`;
        });
      }
    }
  });

  document.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-parking-bulk-save]')) return;
    event.preventDefault();
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const body = new URLSearchParams(new FormData(form));
      const res = await fetch(form.action, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: body.toString(),
        credentials: 'same-origin',
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || 'Could not save vehicles');

      const panelId = form.getAttribute('data-panel-id');
      const panel = panelId ? document.getElementById(panelId) : null;
      if (panel) panel.hidden = true;

      if (parkingResults) {
        const refreshRes = await fetch(window.location.href, {
          headers: { Accept: 'text/html' },
          credentials: 'same-origin',
        });
        if (refreshRes.ok) {
          const html = await refreshRes.text();
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const nextResults = doc.querySelector('[data-parking-results]');
          if (nextResults) parkingResults.innerHTML = nextResults.innerHTML;
        }
      }
      showToast('Vehicles saved.');
    } catch (err) {
      showToast(err.message || 'Could not save vehicles.', 3200);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-edit-toggle]') : null;
    if (!button) return;
    const targetId = button.getAttribute('data-edit-toggle');
    const row = targetId ? document.getElementById(targetId) : null;
    if (!row) return;
    const willOpen = row.hidden;
    row.hidden = !willOpen;
    button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) {
      const firstInput = row.querySelector('input[name="number"]');
      if (firstInput) firstInput.focus();
    }
  });

  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-edit-close]') : null;
    if (!button) return;
    const targetId = button.getAttribute('data-edit-close');
    const row = targetId ? document.getElementById(targetId) : null;
    if (!row) return;
    row.hidden = true;
    const toggle = document.querySelector(`[data-edit-toggle="${targetId}"]`);
    if (toggle) {
      toggle.setAttribute('aria-expanded', 'false');
      toggle.focus();
    }
  });

  // -------------------------------------------------------------------------
  // Global loading / saving / uploading spinner overlay
  // -------------------------------------------------------------------------
  const appLoader = document.querySelector('[data-app-loader]');
  const appLoaderText = document.querySelector('[data-app-loader-text]');
  let navLoaderTimer = null;

  function showLoader(message = 'Loading…') {
    if (!appLoader) return;
    if (appLoaderText) appLoaderText.textContent = message;
    appLoader.hidden = false;
  }

  function hideLoader() {
    if (navLoaderTimer) {
      window.clearTimeout(navLoaderTimer);
      navLoaderTimer = null;
    }
    if (appLoader) appLoader.hidden = true;
  }

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.matches('[data-parking-bulk-save]')) {
      showLoader('Saving…');
      return;
    }
    // Defer check so defaultPrevented listeners run first
    window.setTimeout(() => {
      if (event.defaultPrevented) return;
      const action = String(form.getAttribute('action') || '').toLowerCase();
      if (action.includes('delete')) {
        showLoader('Deleting…');
      } else if (action.includes('documents') || action.includes('import') || action.includes('upload')) {
        showLoader('Uploading…');
      } else if (action.includes('/login') || (form.method || 'get').toLowerCase() === 'get') {
        showLoader('Loading…');
      } else if (action.includes('/logout')) {
        showLoader('Signing out…');
      } else {
        showLoader('Saving…');
      }
    }, 0);
  });

  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link) return;
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.target && link.target !== '_self') return;
    if (link.hasAttribute('download')) return;
    const rawHref = link.getAttribute('href') || '';
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:') || rawHref.startsWith('javascript:')) return;
    if (rawHref.includes('/export') || rawHref.includes('/download')) return;
    try {
      const targetUrl = new URL(link.href, window.location.href);
      if (targetUrl.origin === window.location.origin && targetUrl.pathname === window.location.pathname && targetUrl.search === window.location.search && targetUrl.hash) {
        return;
      }
    } catch {
      // ignore malformed URL
    }
    if (navLoaderTimer) window.clearTimeout(navLoaderTimer);
    navLoaderTimer = window.setTimeout(() => showLoader('Loading…'), 180);
  });

  // Hide spinner when background parking save completes
  const origFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    try {
      return await origFetch(...args);
    } finally {
      hideLoader();
    }
  };

  // -------------------------------------------------------------------------
  // Notification bell: mark individual notices read (1 by 1) & mark all read
  // -------------------------------------------------------------------------
  function updateNotifBadge(count) {
    const badge = document.querySelector('[data-notif-badge]');
    if (!badge) return;
    const n = Math.max(0, Number(count) || 0);
    badge.textContent = String(n);
    badge.hidden = n === 0;
  }

  document.addEventListener('click', async (event) => {
    const item = event.target instanceof Element ? event.target.closest('[data-notif-item]') : null;
    if (item) {
      const noticeId = item.getAttribute('data-notif-item');
      if (noticeId && item.classList.contains('is-unread')) {
        item.classList.remove('is-unread');
        try {
          const res = await fetch(`/notices/${encodeURIComponent(noticeId)}/read`, {
            method: 'POST',
            headers: { 'X-Requested-With': 'fetch' },
            credentials: 'same-origin',
          });
          if (res.ok) {
            const data = await res.json();
            updateNotifBadge(data.unreadCount);
          }
        } catch {
          // ignore network error
        }
      }
      return;
    }

    const markAll = event.target instanceof Element ? event.target.closest('[data-notif-mark-all]') : null;
    if (markAll) {
      try {
        const res = await fetch('/notices/read-all', {
          method: 'POST',
          headers: { 'X-Requested-With': 'fetch' },
          credentials: 'same-origin',
        });
        if (res.ok) {
          document.querySelectorAll('[data-notif-item].is-unread').forEach((el) => el.classList.remove('is-unread'));
          updateNotifBadge(0);
        }
      } catch {
        // ignore network error
      }
    }
  });

  window.addEventListener('pageshow', hideLoader);
  window.addEventListener('pagehide', hideLoader);
})();
