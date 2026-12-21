(function () {
    'use strict';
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
        node.scrollIntoView({block:'nearest',behavior:'instant'});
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
        field('send').disabled = value || demo;
        ['email', 'name', 'category', 'comment'].forEach(function (name) { field(name).disabled = value; });
        field('send').textContent = value
            ? t('lang_feedback_sending', 'Sending...') : t('lang_feedback_send', 'Send');
        field('form').setAttribute('aria-busy', String(value));
    }
    $(document).on('show.bs.modal', '#posnic_feedback_dialog', function () {
        // Only fetch after the user opens the form. Never overwrite manual edits
        // if context arrives after they have begun typing.
        const assist = !!$(this).data('assistSubmit');
        field('assist_context').hidden = !assist;
        attachment();
        if (opened || contextLoaded) { return; }
        opened = true;
        PosnicPro.get('base/help-feedback', function (response) {
            opened = false;
            contextLoaded = true;
            var data = (response && response.data) || {};
            demo = data.demo === true;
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
        }, function () { opened = false; });
    });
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
        if (demo || busy || !this.reportValidity()) { return; }
        if (!field('comment').value.trim()) { field('comment').focus(); return; }
        const transcript = field('transcript').value;
        if (field('include_chat').checked && !transcript.trim()) {
            field('transcript').setAttribute('aria-invalid','true');
            status(t('lang_feedback_transcript_required', 'Enter the conversation text or uncheck the attachment.'), false);
            field('transcript').focus();
            return;
        }
        pending(true);
        field('status').hidden = true;
        var data = {};
        ['email', 'name', 'category', 'comment', 'website'].forEach(function (name) { data[name] = field(name).value.trim(); });
        const sendChat = $('#posnic_feedback_dialog').data('assistSubmit');
        if (field('include_chat').checked && sendChat) {
            if (!contextLoaded || data.website) { pending(false); status(t('lang_feedback_failed', 'Could not send your message.'), false); return; }
            Promise.resolve().then(function () { return sendChat(data, transcript); }).then(function (result) {
                if (!result || !result.reference) throw Error(t('lang_feedback_failed', 'Could not send your message.'));
                field('comment').value = '';
                attachment();
                status(t('lang_feedback_received', 'Posnic support received your message. Reference:') + ' ' + result.reference, true);
            }).catch(function (error) { status(error.message, false); }).finally(function () { pending(false); });
            return;
        }
        PosnicPro.request({ url: 'base/help-feedback', method: 'POST', timeout: 30000, data: JSON.stringify(data), quietStatuses: [400, 403, 429, 502, 503] }, function (response) {
            pending(false);
            if (response.type !== 'success' || !response.data || !response.data.reference) {
                status(t('lang_feedback_failed', 'Could not send your message. Your comment is kept; please retry.'), false);
                return;
            }
            status(t('lang_feedback_received', 'Posnic support received your message. Reference:') + ' ' + response.data.reference, true);
            field('comment').value = '';
        }, function (xhr) {
            pending(false);
            status((xhr.responseJSON && xhr.responseJSON.message) || t('lang_feedback_offline', 'Could not send. Check your internet connection and retry. Your comment is kept.'), false);
        });
    });
})();
