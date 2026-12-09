'use strict';

// Capture at the device rate. The relay accepts mono linear PCM at 16 kHz.
window.PosnicAssistCapture = function (onReady) {
    let finish, abort;
    const result = new Promise((resolve, reject) => {
        let stream, context, node, source, timer, done = false;
        let total = 0, firstVoice = -1, lastVoice = 0;
        const blocks = [];

        function close(send, error) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            source?.disconnect();
            node?.disconnect();
            stream?.getTracks().forEach(track => track.stop());
            context?.close().catch(() => {});
            if (error) return reject(error);
            if (!send || firstVoice === -1) return resolve('');

            const rate = context.sampleRate;
            const start = Math.max(0, firstVoice - Math.round(rate * 0.2));
            const end = Math.min(total, lastVoice + Math.round(rate * 0.2));
            const speech = new Float32Array(end - start);
            let position = 0;
            for (const block of blocks) {
                const from = Math.max(start, position), to = Math.min(end, position + block.length);
                if (from < to) speech.set(block.subarray(from - position, to - position), from - start);
                position += block.length;
            }
            const count = Math.min(320000, Math.round(speech.length * 16000 / rate));
            const bytes = new Uint8Array(count * 2);
            const pcm = new DataView(bytes.buffer);
            for (let i = 0; i < count; i++) {
                const from = Math.min(speech.length - 1, Math.floor(i * rate / 16000));
                const to = Math.min(speech.length, Math.max(from + 1, Math.floor((i + 1) * rate / 16000)));
                let sum = 0;
                for (let j = from; j < to; j++) sum += speech[j];
                pcm.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, sum / (to - from))) * 32767), true);
            }
            let binary = '';
            for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
            resolve(btoa(binary));
        }

        finish = () => close(true);
        abort = () => close(false);
        (async () => {
            stream = await navigator.mediaDevices.getUserMedia({audio:true, video:false});
            if (done) { stream.getTracks().forEach(track => track.stop()); return; }
            context = new AudioContext();
            await context.resume();
            if (done) return;
            const rate = context.sampleRate;
            source = context.createMediaStreamSource(stream);
            node = context.createScriptProcessor(2048, 1, 1);
            node.onaudioprocess = event => {
                if (done) return;
                const input = event.inputBuffer.getChannelData(0);
                const block = input.slice(0, Math.min(input.length, rate * 20 - total));
                let power = 0;
                for (const value of block) power += value * value;
                if (Math.sqrt(power / block.length) > 0.014) {
                    if (firstVoice === -1) firstVoice = total;
                    lastVoice = total + block.length;
                }
                blocks.push(block);
                total += block.length;
                if (total >= rate * 20 || (firstVoice >= 0 && total - lastVoice >= rate * 0.9)) finish();
            };
            source.connect(node);
            node.connect(context.destination);
            timer = setTimeout(finish, 20000);
            onReady?.();
        })().catch(error => close(false, error));
    });
    return {result, finish, abort};
};
