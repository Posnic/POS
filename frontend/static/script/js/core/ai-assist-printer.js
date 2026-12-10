/* AI Assist checks the local till through the same printer bridge as Hardware Manager. */
(function () {
    'use strict';
    const normal = value => String(value || '').trim().toLowerCase();

    async function inspect(api, kitchen) {
        const notes = [], samples = [];
        const [queues, config, standard, recovery, polling] = await Promise.allSettled([
            api.printer.list(),
            kitchen ? api.kot.getConfig() : api.printer.getDocumentSettings(),
            api.printer.getDefault(),
            api.printer.recoveryStatus?.(),
            kitchen ? api.kot.getStatus() : api.bill?.getStatus?.()
        ]);
        const installed = queues.value || [];
        const names = installed.map(p => p.name);
        notes.push(names.length ? 'Installed queues: ' + names.join(', ') : 'No installed queues could be listed. Check Printers in your operating system and reconnect the device.');
        const settings = config.value;
        if (!settings) notes.push('The saved printer selection could not be read.');
        const targets = kitchen ? settings?.printers || settings?.printerNames || [] : settings?.sales || [];
        if (kitchen && !targets.length) notes.push('Check the kitchen printer assignment in Kitchen settings.');
        if (polling.value?.isPolling === false) notes.push(kitchen ? PosnicPro.i18n.t('lang_kitchen_ticket_polling_is_stopped_on_this', 'Kitchen ticket polling is stopped on this till.') : PosnicPro.i18n.t('lang_the_bill_print_worker_is_stopped_on_this_t', 'The bill print worker is stopped on this till. This affects queued bills.'));
        for (const entry of targets) {
            const target = typeof entry === 'string' ? {name:entry} : entry;
            const useDefault = !target.name || normal(target.name) === 'default';
            const name = useDefault ? standard.value?.name || (typeof standard.value === 'string' ? standard.value : '') : target.name;
            const found = installed.find(p => normal(p.name) === normal(name));
            const label = (useDefault ? PosnicPro.i18n.t('lang_system_default_2', 'System default: ') : PosnicPro.i18n.t('lang_selected_printer', 'Selected printer: ')) + (name || 'unavailable');
            if (!found) { notes.push(label + '. No matching queue was found. Choose the intended printer in Settings.'); continue; }
            let live;
            if (api.platform === 'win32' && api.printer.inspectQueue) {
                try { live = await api.printer.inspectQueue(found.name); }
                catch { notes.push('Live Windows status was unavailable for ' + found.name + '.'); }
            }
            if (live?.port) notes.push(found.name + ' uses ' + live.port + '. ' +
                (live.present === true ? 'Windows detected the USB device.' : live.present === false ? 'Windows could not detect the assigned USB device. Check the cable and port.' : ''));
            if (live?.waiting) notes.push(live.waiting + ' job(s) in the Windows queue, including ' + live.blocked + ' reporting trouble. Check them before resending.');
            const fault = {3:'low paper',4:'out of paper',7:'cover open',8:'paper jam',9:'offline',10:'service required',11:'output bin full'}[live?.detectedError];
            if (fault) notes.push('The printer driver reports ' + fault + '.');
            const health = live || recovery.value?.health?.find(p => normal(p.printer) === normal(name));
            const jobs = (recovery.value?.jobs || []).filter(j => normal(j.printer) === normal(name) && (j.canRecover || /failed|uncertain|unknown|offline/i.test(j.status)));
            notes.push(label + ' is installed.' + (health?.workOffline === true ? ' Windows last reported Work Offline.' : ''));
            if (jobs.length) notes.push(jobs.length + ' job(s) need attention for this queue. Check print history before retrying a bill.');
            if (!kitchen && health?.workOffline !== true && live?.present !== false && !live?.blocked && ![4,7,8,9,10,11].includes(live?.detectedError)) samples.push({...target,name:found.name,copies:1});
        }
        if (recovery.value?.helper?.state === 'backoff') notes.push('The Windows print helper is backing off after a failure. Open Hardware Manager to inspect its diagnostics.');
        return {notes,samples};
    }

    function show(feed, reply, authorize, canAct) {
        const kitchen = reply.printer_kind === 'kitchen', api = window.electronAPI;
        const box = $('<section class="assist-sale-review assist-answer">').appendTo(feed);
        const status = $('<div role="status">').appendTo(box);
        const actions = $('<div class="assist-file-actions">').appendTo(box);
        const tools = $('<div class="assist-file-actions">').appendTo(box);
        const say = text => $('<p>').text(text).appendTo(status);
        const button = (host,label,run) => $('<button type="button" class="assist-choose-file">').text(label).appendTo(host).on('click',run);
        if (PosnicPro.userACL?.branch?.write) $('<a class="assist-page-link">').attr('href', kitchen ? '#/settings/kitchen' : '#/settings/printers').text(kitchen ? PosnicPro.i18n.t('lang_kitchen_settings', 'Kitchen settings') : PosnicPro.i18n.t('lang_printer_settings', 'Printer Settings')).appendTo(tools);
        $('<button type="button" class="assist-choose-file" data-assist-support>').text(PosnicPro.i18n.t('lang_contact_support', 'Contact support')).appendTo(tools);
        if (api?.desktop?.open && PosnicPro.userACL?.branch?.write) button(tools,'Hardware diagnostics', async () => {
            try { await api.desktop.open(kitchen ? 'hardware:kot' : 'hardware:receipt'); }
            catch (error) { say('Hardware Manager could not open: ' + error.message); }
        });
        function sample(target) {
            if (!reply.allow_sample || !canAct()) return;
            button(actions,api ? 'Test ' + target.name + ' (1 copy)' : 'Open test print dialog',async function () {
                if (!canAct()) return;
                actions.empty();
                try {
                    await authorize();
                    if (!canAct() || !box[0].isConnected) return;
                    await PosnicPro.printSettings.printSample(target);
                    say(api ? PosnicPro.i18n.t('lang_one_sample_was_submitted_did_a_readable_sl', 'One sample was submitted. Did a readable slip come out?') : PosnicPro.i18n.t('lang_the_print_dialog_closed_did_a_readable_sli', 'The print dialog closed. Did a readable slip come out?'));
                    for (const [label,text] of [
                        ['Yes, readable','The sample printed. If only sales fail, check Auto Print and the sales receipt destination.'],
                        ['No paper','Check the printer power, paper, lid and cable. In the operating system, check whether this queue is paused or offline. Check existing jobs before printing again.'],
                        ['Blank or faded','Use the printer feed button. Check that the thermal side of the roll faces the print head. Compare with the printer’s own self-test.']
                    ]) button(actions,label,()=>{actions.empty();say(text);});
                } catch (error) { say('Sample could not be confirmed: ' + error.message + '. Check the queue before retrying.'); }
            });
        }
        async function check() {
            status.empty(); actions.empty();
            if (!api?.printer?.list) {
                say('The browser selects a destination in its print dialog. Compare that name with the printer at the counter. Desktop POS can also check installed queues and the saved printer.');
                if (!kitchen) sample({name:'default',pageSize:'80mm',copies:1});
                return;
            }
            if (!reply.inspect_device) return;
            say('Checking this till’s printer settings and installed queues…');
            try {
                const report = await inspect(api,kitchen);
                if (!box[0].isConnected) return;
                status.empty(); report.notes.forEach(say); report.samples.forEach(sample);
                button(actions,'Check again',check);
            } catch (error) { status.empty(); say('Could not complete the device check: ' + error.message); button(actions,'Check again',check); }
        }
        check();
    }
    PosnicPro.assistPrinter = {inspect,show};
}());
