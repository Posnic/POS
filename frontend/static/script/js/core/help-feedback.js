(function () {
    'use strict';
    var session = 0;
    var busy = false;
    var opened = false;
    var contextLoaded = false;
    var demo = false;
    function field(name) { return document.getElementById('posnic_feedback_' + name); }
    function t(key, fallback) {
        return PosnicPro.i18n && PosnicPro.i18n.t ? PosnicPro.i18n.t(key, fallback) : fallback;
    }
    function status(message, ok) {
        var node = field('status');
        node.hidden = false;
        node.className = 'alert ' + (ok ? 'alert-success' : 'alert-danger');
        node.textContent = message;
        // Disabling Send can leave the keyboard on the document body.
        if (field('dialog').classList.contains('show') &&
            (document.activeElement === document.body || document.activeElement === field('send'))) {
            node.focus({preventScroll:true});
        }
        if (typeof node.scrollIntoView === 'function') node.scrollIntoView({block:'nearest',behavior:'instant'});
    }
    function clearAttachmentError() {
        if (field('transcript').getAttribute('aria-invalid') !== 'true') return;
        field('transcript').removeAttribute('aria-invalid');
        field('status').hidden = true;
        field('status').textContent = '';
    }
    $(document).on('input', '#posnic_feedback_transcript', function () {
        if (this.value.trim()) clearAttachmentError();
    });
    function attachment(text) {
        clearAttachmentError();
        const visible = typeof text === 'string';
        field('include_chat').checked = visible;
        field('include_chat').setAttribute('aria-expanded', String(visible));
        field('attachment').hidden = !visible;
        field('transcript').disabled = !visible || busy;
        field('transcript').value = visible ? text : '';
    }
    $(document).on('change', '#posnic_feedback_include_chat', function () {
        const preview = $('#posnic_feedback_dialog').data('assistPreview');
        try {
            attachment(this.checked && preview ? preview() : undefined);
            if (this.checked) field('transcript').focus();
        } catch (error) {
            attachment();
            status(error.message, false);
        }
    });
    function pending(value) {
        busy = value;
        field('include_chat').disabled = value || demo;
        field('transcript').disabled = value || !field('include_chat').checked;
        field('send').disabled = value || demo || !contextLoaded;
        ['email', 'name', 'category', 'comment'].forEach(function (name) { field(name).disabled = value; });
        field('send').textContent = value
            ? t('lang_feedback_sending', 'Sending...') : t('lang_feedback_send', 'Send');
        field('form').setAttribute('aria-busy', String(value));
    }
    // A draft belongs to the current operator and outlet. Late replies must
    // never populate a different session, even while the modal is opening.
    $(document).on('posnic:feedback-reset', '#posnic_feedback_dialog', function () {
        session++;
        opened = contextLoaded = demo = false;
        field('form').reset();
        ['email', 'name'].forEach(function (name) { delete field(name).dataset.edited; });
        attachment();
        pending(false);
        field('retry').hidden = true;
        field('send').hidden = false;
        field('assist_context').hidden = true;
        field('context').textContent = '';
        field('status').hidden = true;
        field('status').textContent = '';
        if ($(this).hasClass('show')) $(this).modal('hide');
    });
    $(document).on('show.bs.modal', '#posnic_feedback_dialog', function () {
        const scope = session;
        // Bootstrap ignores hide() during its opening transition.
        $(this).one('shown.bs.modal', function () {
            if (scope !== session) $(this).modal('hide');
            else if (!field('retry').hidden) field('retry').focus();
            else if (demo) field('status').focus();
            else if (document.activeElement === this) field('category').focus();
        });
        // Only fetch after the user opens the form. Never overwrite manual edits
        // if context arrives after they have begun typing.
        const assist = !!$(this).data('assistSubmit');
        field('assist_context').hidden = !assist;
        attachment();
        loadContext();
    });
    $(document).on('click', '#posnic_feedback_retry', loadContext);
    function loadContext() {
        if (opened || contextLoaded) return;
        const scope = session;
        const retrying = !field('retry').hidden;
        field('status').hidden = true;
        field('retry').hidden = true;
        field('send').hidden = false;
        field('send').disabled = true;
        field('send').textContent = t('lang_loading_3', 'Loading…');
        function unavailable() {
            if (scope !== session) return;
            opened = false;
            field('send').hidden = true;
            field('retry').hidden = false;
            status(t('lang_something_went_wrong_please_try_again', 'Something went wrong. Please try again.'), false);
            if (retrying && field('dialog').classList.contains('show')) field('retry').focus();
        }
        opened = true;
        PosnicPro.get('base/help-feedback', function (response) {
            if (scope !== session) return;
            if (!response || response.type === 'error' || !response.data) return unavailable();
            opened = false;
            contextLoaded = true;
            var data = (response && response.data) || {};
            demo = data.demo === true;
            pending(false);
            if (demo) {
                field('send').disabled = true;
                status(t('lang_feedback_demo_disabled', 'This is a public demo. Sending messages is switched off.'), false);
                field('status').className = 'alert alert-info';
            }
            ['email', 'name'].forEach(function (name) {
                if (!field(name).value && !field(name).dataset.edited) { field(name).value = data[name] || ''; }
            });
            var details = [data.branch, data.account, data.version].filter(Boolean).join(' · ');
            field('context').textContent = details ? t('lang_feedback_included', 'Shop / account / version included:') + ' ' + details : '';
            if (retrying && field('dialog').classList.contains('show')) {
                field(demo ? 'status' : 'comment').focus();
            }
        }, unavailable);
    }
    $(document).on('input', '#posnic_feedback_email, #posnic_feedback_name', function () {
        this.dataset.edited = 'true';
    });
    // Closing does not discard the draft. Prevent a dismissal during a request
    // so its result remains visible, including when Escape/backdrop is used.
    $(document).on('hide.bs.modal', '#posnic_feedback_dialog', function (event) {
        if (busy) { event.preventDefault(); }
    });
    $(document).on('hidden.bs.modal', '#posnic_feedback_dialog', function () {
        attachment();
        if (!demo) {
            field('status').hidden = true;
            field('status').textContent = '';
        }
        $(this).removeData('assistSubmit').removeData('assistPreview');
    });
    $(document).on('submit', '#posnic_feedback_form', function (event) {
        event.preventDefault();
        if (!contextLoaded || demo || busy || !this.reportValidity()) { return; }
        if (!field('comment').value.trim()) { field('comment').focus(); return; }
        const transcript = field('transcript').value;
        if (field('include_chat').checked && !transcript.trim()) {
            field('transcript').setAttribute('aria-invalid','true');
            status(t('lang_feedback_transcript_required', 'Enter the conversation text or uncheck the attachment.'), false);
            field('transcript').focus();
            return;
        }
        const scope = session;
        pending(true);
        field('status').hidden = true;
        var data = {};
        ['email', 'name', 'category', 'comment', 'website'].forEach(function (name) { data[name] = field(name).value.trim(); });
        const sendChat = $('#posnic_feedback_dialog').data('assistSubmit');
        if (field('include_chat').checked) {
            if (!sendChat || !contextLoaded || data.website) { pending(false); status(t('lang_feedback_failed', 'Could not send your message.'), false); return; }
            Promise.resolve().then(function () { if (scope === session) return sendChat(data, transcript); }).then(function (result) {
                if (scope !== session) return;
                if (!result || !result.reference) throw Error(t('lang_feedback_failed', 'Could not send your message.'));
                field('comment').value = '';
                attachment();
                status(t('lang_feedback_received', 'Posnic support received your message. Reference:') + ' ' + result.reference, true);
            }).catch(function (error) { if (scope === session) status(error.message, false); }).finally(function () { if (scope === session) pending(false); });
            return;
        }
        PosnicPro.request({ url: 'base/help-feedback', method: 'POST', timeout: 30000, data: JSON.stringify(data), quietStatuses: [400, 403, 429, 502, 503] }, function (response) {
            if (scope !== session) return;
            pending(false);
            if (response.type !== 'success' || !response.data || !response.data.reference) {
                status(t('lang_feedback_failed', 'Could not send your message. Your comment is kept; please retry.'), false);
                return;
            }
            status(t('lang_feedback_received', 'Posnic support received your message. Reference:') + ' ' + response.data.reference, true);
            field('comment').value = '';
        }, function (xhr) {
            if (scope !== session) return;
            pending(false);
            status((xhr.responseJSON && xhr.responseJSON.message) || t('lang_feedback_offline', 'Could not send. Check your internet connection and retry. Your comment is kept.'), false);
        });
    });
})();
