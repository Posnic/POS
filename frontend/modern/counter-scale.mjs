// Subscribe only while weighing. Never seed a new item from a previous
// reading, or extend its lifetime when another screen requests a replay.
export function counterScale(enabled,hardware) {
    if (enabled!==true || typeof hardware?.onUsbData!=='function') return;
    return {
        isAvailable:()=>true,
        startMonitoring(receive) {
            const opened=Date.now();
            let last=opened-1,active=true;
            const remove=hardware.onUsbData(sample=>{
                if (!active) return;
                const at=Date.parse(sample?.timestamp);
                const now=Date.now();
                if (!Number.isFinite(at) || at>now || sample.isValid!==true ||
                    sample.stable!==true || !Number.isFinite(sample.weight) || sample.weight<=0) {
                    last=Math.max(last,now);
                    receive(null);
                    return;
                }
                if (at<=last) return;
                last=at;
                const remaining=2500-(now-at);
                receive(remaining>0?sample.weight:null,remaining);
            });
            return ()=>{
                if (!active) return;
                active=false;
                remove?.();
            };
        }
    };
}
