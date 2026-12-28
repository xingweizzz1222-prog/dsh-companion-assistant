// The host owns the dialog, scrolling, navigation and theme. Limit all rules
// to this section and respond to its actual available width, including desktop.
export const styles=`
[data-dsh-memory] {
  --dm-ink:var(--dsw-alias-label-primary);
  --dm-sub:var(--dsw-alias-label-secondary);
  --dm-edge:var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l4));
  --dm-line:var(--dsw-alias-border-l2);
  --dm-bg:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));
  --dm-soft:color-mix(in srgb,var(--dm-ink) 4%,var(--dm-bg));
  --dm-bad:var(--dsw-alias-state-error-primary);
  --dm-link:var(--dsw-alias-state-business-primary,var(--dm-ink));
  color:var(--dm-ink);container-type:inline-size;padding:8px 0;width:100%;min-width:0;
  font-size:14px;line-height:22px;overflow-wrap:anywhere;
  & *{box-sizing:border-box;min-width:0}
  & svg{flex:none;display:block}
  & p,& h2,& h3,& fieldset{padding:0;border:none;margin:0}
  & h2{font-size:18px;line-height:28px;font-weight:500;flex:1}
  & h3{display:flex;align-items:center;gap:7px;font-size:13px;line-height:22px;font-weight:500;margin-bottom:9px}
  & button,& select,& textarea{color:inherit;font:inherit;border:0;background:transparent;padding:0;margin:0}
  & button{cursor:pointer;display:inline-flex;align-items:center;gap:6px;text-align:start;justify-content:center}
  & button:disabled,& select:disabled{opacity:.53;cursor:default}
  & :focus-visible{outline:2px solid var(--dm-link);outline-offset:2px}
  & .dm-heading,& .dm-setting,& .dm-foot{display:flex;align-items:center;gap:12px;justify-content:space-between}
  & .dm-heading{margin-bottom:12px}
  & .dm-refresh{width:30px;height:30px;border-radius:9px}
  & .dm-meta{display:flex;align-items:center;flex-wrap:wrap;gap:4px 7px;font-size:12px;line-height:18px;color:var(--dm-sub)}
  & .dm-meta span{display:inline-flex;align-items:center;gap:4px}
  & .dm-group{margin-top:20px}
  & .dm-batch{margin-left:auto;font-size:12px;color:var(--dm-sub);padding:3px 2px;font-weight:400}
  & .dm-batch:enabled:hover{color:var(--dm-bad)}
  & .dm-box{background:var(--dm-bg);border:1px solid var(--dm-edge);border-radius:var(--dsw-radius-xl,20px);padding:0 16px}
  & .dm-entry+.dm-entry,& .dm-setting+.dm-setting{border-top:1px solid var(--dm-line)}
  & .dm-tabs{border-bottom:1px solid var(--dm-line);display:flex;align-items:stretch;gap:22px;flex-wrap:wrap}
  & .dm-tabs button{position:relative;color:var(--dm-sub);padding:7px 0 10px}
  & .dm-tabs button[aria-pressed=true]{color:var(--dm-ink);font-weight:500}
  & .dm-tabs button[aria-pressed=true]::after{content:'';position:absolute;inset:auto 0 -1px;height:2px;background:currentColor;border-radius:1px}
  & .dm-tabs span{padding:0 6px;line-height:18px;border-radius:7px;background:var(--dm-soft);font-size:12px;font-variant-numeric:tabular-nums}
  & .dm-line{display:flex;width:100%;padding:12px 0;gap:12px;justify-content:space-between}
  & .dm-line[aria-expanded=true]>svg{transform:rotate(180deg)}
  & .dm-line>svg{color:var(--dm-sub)}
  & .dm-copy{display:flex;flex-direction:column;gap:4px;flex:1;white-space:normal}
  & .dm-infer{color:var(--dm-link)}
  & .dm-detail{padding:0 0 12px}
  & .dm-info{background:var(--dm-soft);padding:12px 14px;border-radius:var(--dsw-radius-md,12px);font-size:13px;line-height:21px}
  & .dm-info strong{font-weight:500;display:block;margin-bottom:5px}
  & .dm-info p,& .dm-note{color:var(--dm-sub);font-size:13px;line-height:20px}
  & .dm-scenes{display:flex;gap:7px;flex-wrap:wrap;margin-top:8px}
  & .dm-scenes span{display:flex;align-items:center;gap:6px;font-size:12px;background:var(--dm-bg);padding:3px 8px;border-radius:8px}
  & .dm-scenes time{color:var(--dm-sub)}
  & .dm-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:12px}
  & .dm-btn,& .dm-danger{font-size:13px;line-height:20px;padding:5px 12px;background:var(--dm-bg);border-radius:10px;border:1px solid var(--dm-edge);min-height:32px}
  & .dm-danger,& .dm-clear,& [role=alert]{color:var(--dm-bad)}
  & .dm-primary{background:var(--dm-ink);color:var(--dm-bg);border-color:transparent}
  & .dm-danger.dm-confirm{background:var(--dm-bad);color:var(--dsw-alias-label-on-color,white);border-color:transparent}
  & .dm-foot{margin-top:18px;flex-wrap:wrap;gap:6px 12px;font-size:12px;line-height:19px;color:var(--dm-sub)}
  & .dm-clear{padding:5px 0;font-size:13px}
  & .dm-setting{padding:14px 0;flex-wrap:wrap}
  & .dm-setting .dm-copy{flex:1 1 138px}
  & .dm-setting select,& textarea{border:1px solid var(--dm-edge);border-radius:10px;padding:7px 9px;max-width:100%;background:var(--dm-bg);color:var(--dm-ink)}
  & .dm-setting select{font-size:13px;min-width:min(160px,100%);max-width:min(290px,100%);text-overflow:ellipsis}
  & textarea{display:block;resize:vertical;width:100%;font-size:14px;line-height:22px;margin:8px 0}
  & .dm-switch{position:relative;display:block;flex:none;appearance:none;width:36px;height:21px;border:0;background:var(--dsw-alias-label-tertiary,var(--dm-sub));margin:0;border-radius:22px;cursor:pointer}
  & .dm-switch:checked{background:var(--dsw-alias-brand-primary,var(--dm-ink))}
  & .dm-switch::before{position:absolute;content:'';width:15px;height:15px;top:3px;left:3px;background:white;border-radius:50%}
  & .dm-switch:checked::before{left:18px}
  & output:not(:empty),& .dm-space{margin-top:14px;display:block;font-size:13px;line-height:21px}
  & output[role=status]{color:var(--dm-sub)}
  & .dm-zero{text-align:center;padding:28px 0;color:var(--dm-sub)}
  @media(hover:hover){
    & button.dm-refresh:enabled:hover,& .dm-btn:not(.dm-primary):enabled:hover{background:var(--dsw-alias-interactive-bg-hover)}
    & .dm-line:enabled:hover,& .dm-tabs button:enabled:hover{color:var(--dm-link)}
    & .dm-clear:enabled:hover{text-decoration:underline}
    & .dm-primary:enabled:hover,& .dm-danger:enabled:hover{opacity:.83}
  }
  @container(max-width:400px){
    & .dm-tabs{justify-content:space-between;gap:4px}
    & .dm-tabs button{gap:3px;font-size:13px}
    & .dm-tabs span{padding:0 4px}
    & .dm-line{gap:6px}
    & .dm-box{padding:0 11px}
    & .dm-setting select{width:100%;max-width:none}
    & .dm-info{padding:11px}
  }
  @media(pointer:coarse){
    & button{min-height:44px}
    & .dm-setting select,& textarea{font-size:16px}
    & .dm-refresh{width:44px}
  }
}
`
