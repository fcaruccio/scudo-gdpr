/**
 * Scudo — Banner & Consent Manager
 *
 * Vanilla JS, zero dipendenze, ~5KB minificato.
 */
(function () {
    'use strict';

    var C = window.scudoConfig || {};
    var COOKIE = C.cookieName || 'scudo_consent';
    var CID_COOKIE = C.cidCookieName || 'scudo_cid';
    var EXPIRY_DAYS = C.expiry || 180;
    var CATS = ['analytics', 'marketing', 'preferences'];

    /* ── Elementi DOM ────────────────────────────────────────────── */

    var banner = document.getElementById('scudo-banner');
    var prefs = document.getElementById('scudo-prefs');
    var reopen = document.getElementById('scudo-reopen');

    if (!banner) return;

    /* ── Utility cookie ──────────────────────────────────────────── */

    function getCookie(name) {
        var v = document.cookie.match('(^|;)\\s*' + name + '\\s*=\\s*([^;]+)');
        return v ? decodeURIComponent(v.pop()) : null;
    }

    function setCookie(name, value, days) {
        var d = new Date();
        d.setTime(d.getTime() + days * 86400000);
        document.cookie = name + '=' + encodeURIComponent(value)
            + ';expires=' + d.toUTCString()
            + ';path=/;SameSite=Lax'+(location.protocol==='https:'?';Secure':'');
    }

    // Un cookie si cancella solo indicando il dominio con cui è stato creato, che da
    // qui non si può leggere: si prova l'host e ogni dominio superiore.
    function deleteCookie(name) {
        var past = name + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';
        var parts = location.hostname.split('.');
        document.cookie = past;
        while (parts.length > 1) {
            document.cookie = past + ';domain=' + parts.join('.');
            parts.shift();
        }
    }

    // Toglie cookie e memoria locale delle categorie negate
    function purge(choices) {
        var stored = document.cookie.split(';').map(function (c) { return c.split('=')[0].trim(); });
        Object.keys(C.cookies || {}).forEach(function (cat) {
            if (choices[cat]) return;
            C.cookies[cat].forEach(function (known) {
                var isPrefix = known.slice(-1) === '_' || known === '_hj' || known === 'BrevoConversations';
                function matches(name) { return isPrefix ? name.indexOf(known) === 0 : name === known; }
                stored.filter(matches).forEach(deleteCookie);
                try {
                    Object.keys(localStorage).filter(matches).forEach(function (k) { localStorage.removeItem(k); });
                } catch (e) { /* memoria locale non disponibile */ }
            });
        });
    }

    /* ── UUID semplice ───────────────────────────────────────────── */

    function uuid() {
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
            var r = Math.random() * 16 | 0;
            return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        });
    }

    /* ── Leggi il consenso dal cookie ────────────────────────────── */

    function readConsent() {
        var raw = getCookie(COOKIE);
        if (!raw) return null;
        try {
            var data = JSON.parse(raw);
            if (!data || !data.choices) return null;
            // Controlla scadenza
            var maxAge = EXPIRY_DAYS * 86400;
            if ((Date.now() / 1000 - (data.timestamp || 0)) > maxAge) return null;
            // Controlla versione policy
            if (data.policy_version !== C.policyVersion) return null;
            return data.choices;
        } catch (e) {
            return null;
        }
    }

    /* ── Salva il consenso ───────────────────────────────────────── */

    function saveConsent(choices, actionType) {
        var previous = readConsent();

        // Cookie consenso (tecnico: non richiede consenso)
        var cookieData = {
            choices: choices,
            timestamp: Math.floor(Date.now() / 1000),
            policy_version: C.policyVersion
        };
        setCookie(COOKIE, JSON.stringify(cookieData), EXPIRY_DAYS);

        // Cookie ID per il log
        var cid = getCookie(CID_COOKIE) || uuid();
        setCookie(CID_COOKIE, cid, EXPIRY_DAYS);

        updateGcm(choices);
        logConsent(choices, actionType, C.nonce, true);
        purge(choices);

        // Attiva gli script bloccati per le categorie consentite
        activateScripts(choices);
        activatePlaceholders(choices);

        // Dispatch evento custom per altri plugin
        document.dispatchEvent(new CustomEvent('scudoConsent', { detail: choices }));

        // Uno script già partito non si può fermare: se è stata revocata una categoria
        // prima concessa, solo ricaricare la pagina interrompe davvero il tracciamento.
        if (previous && CATS.some(function (c) { return previous[c] && !choices[c]; })) {
            location.reload();
        }
    }

    /* ── Google Consent Mode v2 ──────────────────────────────────── */

    function updateGcm(choices) {
        if (!C.gcmEnabled || typeof window.gtag !== 'function') return;
        function state(cat) { return choices[cat] ? 'granted' : 'denied'; }
        window.gtag('consent', 'update', {
            ad_storage: state('marketing'),
            ad_user_data: state('marketing'),
            ad_personalization: state('marketing'),
            analytics_storage: state('analytics'),
            functionality_storage: state('preferences'),
            personalization_storage: state('preferences')
        });
    }

    /* ── Registro dei consensi ───────────────────────────────────── */

    function logConsent(choices, actionType, nonce, retry) {
        if (!C.ajaxUrl) return;
        var fd = new FormData();
        fd.append('action', 'scudo_save_consent');
        fd.append('nonce', nonce);
        fd.append('consent_action', actionType);
        fd.append('choices', JSON.stringify(choices));
        // keepalive: la richiesta deve arrivare anche se la pagina si ricarica
        fetch(C.ajaxUrl, { method: 'POST', body: fd, credentials: 'same-origin', keepalive: true }).then(function (r) {
            // Pagina servita dalla cache con nonce scaduto: se ne chiede uno nuovo
            if (r.status !== 403 || !retry) return;
            return fetch(C.ajaxUrl + '?action=scudo_nonce', { credentials: 'same-origin' })
                .then(function (n) { return n.json(); })
                .then(function (n) { logConsent(choices, actionType, n.data, false); });
        }).catch(function () {});
    }

    /* ── Attiva script bloccati ──────────────────────────────────── */

    // Rispetta l'ordine della pagina: uno script esterno senza async o defer deve finire
    // di caricarsi prima di eseguire il successivo, altrimenti chi dipende da lui fallisce.
    function activateScripts(choices) {
        var queue = Array.prototype.filter.call(
            document.querySelectorAll('script[type="text/plain"][data-gdpr-category]'),
            function (s) { return choices[s.getAttribute('data-gdpr-category')]; }
        );

        (function next() {
            var old = queue.shift();
            if (!old) return;
            if (!old.parentNode) return next();

            var script = document.createElement('script');
            for (var i = 0; i < old.attributes.length; i++) {
                var attr = old.attributes[i];
                if (/^(type|data-gdpr-category|data-gdpr-type)$/.test(attr.name)) continue;
                script.setAttribute(attr.name, attr.value);
            }
            if (old.getAttribute('data-gdpr-type')) script.type = old.getAttribute('data-gdpr-type');
            script.textContent = old.textContent;

            var wait = script.src && !old.hasAttribute('async') && !old.hasAttribute('defer') && script.type !== 'module';
            if (wait) script.onload = script.onerror = next;
            old.parentNode.replaceChild(script, old);
            if (!wait) next();
        })();
    }

    /* ── Attiva placeholder iframe ───────────────────────────────── */

    function activatePlaceholders(choices) {
        var placeholders = document.querySelectorAll('.scudo-placeholder[data-gdpr-category]');
        for (var i = 0; i < placeholders.length; i++) {
            var cat = placeholders[i].getAttribute('data-gdpr-category');
            if (choices[cat]) {
                restoreIframe(placeholders[i]);
            }
        }
    }

    function restoreIframe(placeholder) {
        var src = placeholder.getAttribute('data-gdpr-src');
        if (!src) return;
        // Ricostruisce l'iframe con tutti i suoi attributi (title, allow, class…)
        var tpl = document.createElement('template');
        tpl.innerHTML = '<iframe ' + decodeURIComponent(placeholder.getAttribute('data-gdpr-attrs') || '') + '></iframe>';
        var iframe = tpl.content.firstChild;
        iframe.src = src;
        if (!iframe.hasAttribute('loading')) iframe.setAttribute('loading', 'lazy');
        if (!iframe.hasAttribute('allowfullscreen')) iframe.setAttribute('allowfullscreen', '');
        placeholder.parentNode.replaceChild(iframe, placeholder);
    }

    /* ── Mostra / Nascondi ───────────────────────────────────────── */

    function showBanner() {
        banner.hidden = false;
        banner.setAttribute('aria-hidden', 'false');
        if (reopen) reopen.hidden = true;
        // Il focus va al banner, non al primo pulsante: altrimenti «Accetta» apparirebbe
        // evidenziato rispetto a «Rifiuta» e un Invio premuto per caso varrebbe consenso.
        banner.tabIndex = -1;
        banner.style.outline = 'none';
        banner.focus({ preventScroll: true });
    }

    function hideBanner() {
        banner.hidden = true;
        banner.setAttribute('aria-hidden', 'true');
        if (reopen) reopen.hidden = false;
    }

    function showPrefs() {
        prefs.hidden = false;
        prefs.setAttribute('aria-hidden', 'false');
        // Imposta toggle in base al consenso corrente
        var consent = readConsent();
        for (var i = 0; i < CATS.length; i++) {
            var cb = prefs.querySelector('[data-gdpr-cat="' + CATS[i] + '"]');
            if (cb) cb.checked = consent ? !!consent[CATS[i]] : false;
        }
        // Focus sul pannello
        var closeBtn = prefs.querySelector('.scudo-prefs__close');
        if (closeBtn) closeBtn.focus();
        // Blocca scroll body
        document.body.style.overflow = 'hidden';
    }

    function hidePrefs() {
        prefs.hidden = true;
        prefs.setAttribute('aria-hidden', 'true');
        document.body.style.overflow = '';
    }

    /* ── Azioni ──────────────────────────────────────────────────── */

    function acceptAll() {
        var choices = { necessary: true, analytics: true, marketing: true, preferences: true };
        saveConsent(choices, 'accept_all');
        hideBanner();
        hidePrefs();
    }

    function rejectAll() {
        var choices = { necessary: true, analytics: false, marketing: false, preferences: false };
        saveConsent(choices, 'reject_all');
        hideBanner();
        hidePrefs();
    }

    function savePrefs() {
        var choices = { necessary: true };
        for (var i = 0; i < CATS.length; i++) {
            var cb = prefs.querySelector('[data-gdpr-cat="' + CATS[i] + '"]');
            choices[CATS[i]] = cb ? cb.checked : false;
        }
        saveConsent(choices, 'custom');
        hideBanner();
        hidePrefs();
    }

    /* ── Event delegation ────────────────────────────────────────── */

    document.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-gdpr-action]');
        if (!btn) return;

        var action = btn.getAttribute('data-gdpr-action');
        switch (action) {
            case 'accept_all': acceptAll(); break;
            case 'reject_all': rejectAll(); break;
            case 'customize': showPrefs(); break;
            case 'save_prefs': savePrefs(); break;
            case 'close_prefs': hidePrefs(); break;
        }
    });

    // Tastiera: Escape chiude il pannello preferenze
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
            if (!prefs.hidden) {
                hidePrefs();
            } else if (!banner.hidden) {
                rejectAll();
            }
        }
    });

    // Widget riapertura
    if (reopen) {
        reopen.addEventListener('click', function () {
            showPrefs();
        });
    }

    /* ── Init: mostra banner se nessun consenso valido ───────────── */

    var consent = readConsent();
    if (consent === null) {
        showBanner();
    } else {
        // Consenso esistente: il server blocca sempre, qui si sblocca ciò che è stato accettato
        updateGcm(consent);
        activateScripts(consent);
        activatePlaceholders(consent);
        if (reopen) reopen.hidden = false;
    }

})();
