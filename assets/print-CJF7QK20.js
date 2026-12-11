import{i}from"./i18n-BQbCRwlB.js";import{e as t,p as n}from"./files-6apwC85t.js";import{h as $,a as p,b as _}from"./format-CUzs9qoC.js";import{t as d}from"./items-rEh_HywU.js";import{l}from"./labelPrint-69hEBXqT.js";const m=r=>r.items.map(e=>`${e.qty} × ${e.name}${e.variantTitle?` (${e.variantTitle})`:""}`).join(" + ");function y(r){const e=(a,s)=>i.t(`livraison.sheet.${a}`,s),o=r.orders.map((a,s)=>`<tr>
  <td class="num">${s+1}</td>
  <td><b>${t(a.ref)}</b>${d(a)?`<br><span class="muted">${t(d(a))}</span>`:""}</td>
  <td><b>${t(a.customerName)}</b><br>${t(a.phone)}${a.phone2?` / ${t(a.phone2)}`:""}</td>
  <td>${t($(a.wilayaId))} · ${t(a.commune)}<br>${t(a.address)}${a.isStopdesk?`<br><b>${t(e("stopdesk"))}</b>`:""}</td>
  <td>${t(m(a))}${a.deliveryNote?`<br><i>${t(a.deliveryNote)}</i>`:""}</td>
  <td class="num big">${t(p(a.total))}</td>
  <td style="width:90px"></td>
</tr>`).join("");n(r.title,`<h1 style="display:flex;align-items:center;gap:12px">${l(r.logo,"rs-logo","width:44px;height:44px;object-fit:contain;border-radius:9px")}<span>${t(r.title)}</span></h1>
<p class="muted">${t(r.shop)} · ${t(_(r.date))}${r.phone?` · ${t(r.phone)}`:""}</p>
<p><b>${t(e("count",{count:r.orders.length}))}</b> · ${t(e("total"))} <b>${t(p(r.total))}</b></p>
<table><thead><tr><th>#</th><th>${t(e("order"))}</th><th>${t(e("customer"))}</th><th>${t(e("address"))}</th><th>${t(e("products"))}</th><th class="num">${t(e("amount"))}</th><th>${t(e("sign"))}</th></tr></thead>
<tbody>${o||`<tr><td colspan="7">${t(e("empty"))}</td></tr>`}</tbody></table>
<p style="margin-top:24px">${t(e("signLivreur"))} : ____________________ &nbsp; ${t(e("signDepot"))} : ____________________</p>`)}export{y as p};
