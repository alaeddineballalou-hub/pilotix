// « Pilot Message »: Dellal, the AI sales agent. One inbox for WhatsApp, Messenger, Instagram and TikTok
// (Dellal answers, a person can take over), a "Tester Dellal" chat, Dellal's results, and its settings (admin).
// The inbox has three columns on a computer (conversations, the conversation, the customer), two on a tablet
// (the customer opens as a panel) and one on a phone, where a conversation takes the whole screen.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBoutiques } from '../../layout/Boutiques';
import { useMenuCounts } from '../../layout/Shell';
import { backend, serverUrl, shopApi } from '../../lib/backend';
import { CHAT_ORDER_CHANNEL, DELLAL_LIMITS, inAdWindow, staffWindow, UNSENT_BODY } from '@pilotix/shared';
import { da, n, shortWhen } from '../../lib/format';
import { openOrder, openOrderForm } from '../../lib/modals';
import { rightOn } from '../../lib/rights';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { brandFile } from '../../ui/BrandLogo';
import { CopyCode } from '../../ui/CopyCode';
import { Card, ErrorBox, Field, Icon, Kpi, Kpis, Loading, StatusBadge } from '../../ui/kit';
import { toast } from '../../ui/toast';
import { ConfirmButton } from '../admin/bits';
import { AgentHeader, Filters, initials, PeriodSwitch, SaveBar, SearchBox, useEdges, useFillHeight } from '../ai/agent';
import type { PageProps } from '../registry';
import { Bubbles, Composer } from './chat';
import { LahjaCard, LahjaFix } from './lahja';
import { chatPhoto } from './photo';
import { LinkedLine, LinkedPage } from './linkedPage';
import { VoiceRead } from './voice';
import './messages.css';

type Channel = 'whatsapp' | 'messenger' | 'instagram' | 'tiktok' | 'test';
const CH_SHORT: Record<Channel, string> = { whatsapp: 'WA', messenger: 'FB', instagram: 'IG', tiktok: 'TT', test: '🧪' };

export function ChannelBadge({ ch }: { ch: Channel }) {
  const { t } = useTranslation();
  return (
    <span className={`dl-ch dl-${ch}`} title={t(`messages.ch.${ch}`)}>
      {CH_SHORT[ch]}
    </span>
  );
}

/**
 * Messenger, Instagram and WhatsApp (the owner, 22 Dec 2026): Meta's own logo files (assets/brand, never redrawn) in the corner of the customer's photo,
 * the owner's choice 2 (15 Dec 2026: « here we put facebook and instgram logo not fb in »), small, knowing that
 * Instagram's rule asks 29 px. WhatsApp gives no customer photo: the initials stay. The other channels, or a logo file missing: the channel's letters, as before.
 */
const CORNER_LOGO: Partial<Record<Channel, 'facebook' | 'instagram' | 'whatsapp'>> = { messenger: 'facebook', instagram: 'instagram', whatsapp: 'whatsapp' };

function CornerChannel({ ch }: { ch: Channel }) {
  const { t } = useTranslation();
  const brand = CORNER_LOGO[ch];
  const src = brand ? brandFile(brand) : undefined;
  if (!src) return <ChannelBadge ch={ch} />;
  return (
    <span className={`ai-av-logo ai-av-logo-${ch}`} title={t(`messages.ch.${ch}`)}>
      <img src={src} alt={t(`messages.ch.${ch}`)} />
    </span>
  );
}

/** The customer's photo from Meta (Messenger, Instagram), else the initials, with the channel in the corner. */
function Avatar({ name, ch, photo, size = '' }: { name: string; ch: Channel; photo?: string | null; size?: '' | 'sm' | 'lg' }) {
  // Meta's photo links expire: a photo that does not load shows the initials (the next message takes a new one)
  const [broken, setBroken] = useState<string | null>(null);
  const pic = photo && photo !== broken ? photo : null;
  return (
    <span className={`ai-av ${size}`}>
      {pic ? <img className="ai-av-pic" src={pic} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(pic)} /> : <span aria-hidden="true">{initials(name)}</span>}
      <CornerChannel ch={ch} />
    </span>
  );
}

export function Messages({ sub, rest }: PageProps) {
  const { t } = useTranslation();
  const { session } = useSession();
  const admin = !!session?.isAdmin;
  const counts = useMenuCounts();
  const st = useRpc('dellal.inbox', { limit: 1 });
  const current = sub === 'tester' || sub === 'resultats' || (sub === 'reglages' && admin) ? sub : 'inbox';
  const tabs = [
    { key: 'inbox', label: t('messages.tabs.inbox'), icon: 'inbox', href: '#/messages/inbox', count: counts.msgs },
    { key: 'tester', label: t('messages.tabs.tester'), icon: 'play', href: '#/messages/tester' },
    { key: 'resultats', label: t('messages.tabs.resultats'), icon: 'chart', href: '#/messages/resultats' },
    ...(admin ? [{ key: 'reglages', label: t('messages.tabs.reglages'), icon: 'settings', href: '#/messages/reglages' }] : []),
  ];
  return (
    <>
      <AgentHeader agent="messages" title={t('messages.title')} help={t('messages.help')} about={t('ai.about.messages')} on={st.data?.enabled} settings={admin ? '#/messages/reglages' : undefined} tabs={tabs} current={current} />
      {current === 'inbox' && <Inbox selected={rest?.[0] ? Number(rest[0]) : null} />}
      {current === 'tester' && <Tester />}
      {current === 'resultats' && <Results />}
      {current === 'reglages' && <Settings />}
    </>
  );
}

// ---------------------------------------------------------------- inbox
type Tab = 'all' | 'handoff' | 'ai' | 'team' | 'orders';
type Conv = NonNullable<ReturnType<typeof useRpc<'dellal.inbox'>>['data']>['rows'][number];

function Inbox({ selected }: { selected: number | null }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const [tab, setTab] = useState<Tab>('all');
  const [channel, setChannel] = useState<Channel | ''>('');
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const list = useRpc('dellal.inbox', { tab, channel: channel || undefined, q: q.trim() || undefined }, { refetchInterval: 15_000 });
  const d = list.data;
  const off = !!d && !d.enabled;
  const box = useFillHeight<HTMLDivElement>([off]);
  const name = d?.name ?? 'Dellal';
  const go = (id: number | null) => (window.location.hash = id ? `#/messages/inbox/${id}` : '#/messages/inbox');
  useEffect(() => setInfo(false), [selected]);
  // on a phone the conversation covers the screen: the page behind it stays still
  useEffect(() => {
    document.body.classList.toggle('ai-chat-open', !!selected);
    return () => document.body.classList.remove('ai-chat-open');
  }, [selected]);
  return (
    <>
      {off && (
        <div className="warnbox">
          {t('messages.off', { name: d.name })} {session?.isAdmin && <a href="#/messages/reglages">{t('messages.offLink')}</a>}
        </div>
      )}
      <div className="ai-inbox" ref={box}>
        <div className={`ai-inbox-in ${selected ? 'sel' : ''} ${info ? 'info' : ''}`}>
          <section className="ai-list" aria-label={t('messages.tabs.inbox')}>
            <div className="ai-list-top">
              <SearchBox value={q} onChange={setQ} placeholder={t('messages.inbox.search')} />
              <Filters<Tab>
                value={tab}
                onChange={setTab}
                label={t('ai.filters')}
                extra={
                  <select className={`ai-filter-sel ${channel ? 'on' : ''}`} aria-label={t('messages.inbox.channel')} title={t('messages.inbox.allChannels')} value={channel} onChange={(e) => setChannel(e.target.value as Channel | '')}>
                    <option value="">{t('messages.inbox.channel')}</option>
                    {(['whatsapp', 'messenger', 'instagram', 'tiktok'] as Channel[]).map((c) => (
                      <option key={c} value={c}>
                        {t(`messages.ch.${c}`)}
                      </option>
                    ))}
                  </select>
                }
                items={[
                  { value: 'all', label: t('messages.inbox.all'), count: d?.counts.all },
                  { value: 'handoff', label: t('messages.inbox.handoff'), count: d?.counts.handoff, alert: true },
                  { value: 'ai', label: name, count: d?.counts.ai },
                  { value: 'team', label: t('messages.inbox.team'), count: d?.counts.team },
                  { value: 'orders', label: t('messages.inbox.orders'), count: d?.counts.orders },
                ]}
              />
            </div>
            <div className="ai-convs">
              {list.isLoading ? (
                <Loading />
              ) : list.error ? (
                <ErrorBox error={list.error} onRetry={() => list.refetch()} />
              ) : !d?.rows.length ? (
                <p className="ai-note-m ai-pad">{t('messages.inbox.empty')}</p>
              ) : (
                d.rows.map((c) => <ConvRow key={c.id} c={c} on={selected === c.id} name={name} onClick={() => go(c.id)} />)
              )}
            </div>
          </section>
          {selected ? (
            <Thread id={selected} name={name} off={off} info={info} onInfo={setInfo} onBack={() => go(null)} />
          ) : (
            <div className="ai-pick">
              <span className={`ai-face ${d?.enabled ? 'on' : ''}`} aria-hidden="true">
                <Icon name="chat" />
                <i />
              </span>
              <b>{t('messages.inbox.pick')}</b>
              <p>{t('messages.inbox.pickHint')}</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function ConvRow({ c, on, name, onClick }: { c: Conv; on: boolean; name: string; onClick: () => void }) {
  const { t } = useTranslation();
  const who = c.customerName || c.phone || t('messages.unknown');
  // a chat the team took: back to the AI in one click (it answers a customer who is waiting)
  const back = useAction('dellal.setMode', { success: (r) => (r.answered ? t('messages.thread.answered', { name }) : t('messages.thread.modeSaved')) });
  return (
    <div className={`ai-conv-row ${on ? 'on' : ''}`}>
      <button type="button" className={`ai-conv ${on ? 'on' : ''} ${c.unread > 0 ? 'unread' : ''}`} aria-current={on ? 'true' : undefined} onClick={onClick}>
        <Avatar name={who} ch={c.channel} photo={c.customerPhoto} />
        <span className="ai-conv-main">
          <span className="ai-conv-l1">
            <b>
              <bdi>{who}</bdi>
            </b>
            <time dateTime={c.lastMessageAt}>{shortWhen(c.lastMessageAt)}</time>
          </span>
          <span className="ai-conv-l2">
            <span className={`ai-prev${c.lastPreview === UNSENT_BODY ? ' ai-unsent' : ''}`} dir="auto">
              {/* the customer took their last message back (Instagram « unsend »): its words are gone */}
              {c.lastPreview === UNSENT_BODY ? t('messages.thread.unsent') : c.lastPreview}
            </span>
            {c.mode === 'handoff' || c.waiting ? (
              <span className="dl-pill dl-handoff">{t('messages.mode.handoff')}</span>
            ) : c.orderRef ? (
              <span className="dl-pill dl-order ltr">{c.orderRef}</span>
            ) : c.mode === 'human' ? (
              <span className="dl-pill dl-human">{t('messages.mode.human')}</span>
            ) : (
              <span className="dl-by-ai" title={name}>
                <Icon name="sparkles" />
              </span>
            )}
            {c.unread > 0 && <span className="ai-unread">{c.unread}</span>}
          </span>
        </span>
      </button>
      {c.mode === 'human' && (
        <div className="ai-conv-back-bar">
          <button type="button" className="ai-conv-back" disabled={back.isPending} onClick={() => back.mutate({ id: c.id, mode: 'ai' })}>
            <Icon name="sparkles" /> {t('messages.thread.giveBack', { name })}
          </button>
        </div>
      )}
    </div>
  );
}

function Thread({ id, name, off, info, onInfo, onBack }: { id: number; name: string; off: boolean; info: boolean; onInfo: (v: boolean) => void; onBack: () => void }) {
  const { t } = useTranslation();
  const { has, session } = useSession();
  // the boutique open now: its name is who wrote a reply sent from outside Pilotix (its Facebook Page, its Instagram)
  const page = useBoutiques().data?.find((b) => b.current)?.name || session?.shop?.name;
  const q = useRpc('dellal.conversation', { id }, { refetchInterval: 10_000 });
  const [body, setBody] = useState('');
  const reply = useAction('dellal.reply', { onDone: (r) => (setBody(''), r.sendError && toast(r.sendError, 'bad')) });
  const mode = useAction('dellal.setMode', { success: (r) => (r.answered ? t('messages.thread.answered', { name }) : t('messages.thread.modeSaved')) });
  // Escape closes the customer panel, then (on a phone) the conversation
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.modal-wrap')) return;
      if (info) onInfo(false);
      else if (window.matchMedia('(max-width: 699px)').matches) onBack();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [info, onInfo, onBack]);
  if (q.isLoading)
    return (
      <div className="ai-thread">
        <Loading />
      </div>
    );
  if (q.error || !q.data)
    return (
      <div className="ai-thread">
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      </div>
    );
  const { conversation: c, messages, customer, orders } = q.data;
  const who = c.customerName || c.phone || t('messages.unknown');
  // Meta's window: 24 hours after the customer's last message, 7 days for a chat that came from a « send message » ad;
  // after it, a person can still answer with Meta's « human agent » label when the app has that permission
  const win = staffWindow(c.channel, c.lastCustomerAt, Date.now(), c.adWindowUntil, q.data.humanAgent === true);
  const adOpen = win === 'open' && inAdWindow(c.channel, c.lastCustomerAt, Date.now(), c.adWindowUntil);
  const submit = () => win !== 'closed' && body.trim() && !reply.isPending && reply.mutate({ id, body: body.trim() });
  return (
    <>
      <section className="ai-thread" aria-label={who}>
        <header className="ai-th-head">
          <button type="button" className="ai-back" onClick={onBack} aria-label={t('messages.thread.back')} title={t('messages.thread.back')}>
            <Icon name="chevl" />
          </button>
          <Avatar name={who} ch={c.channel} photo={c.customerPhoto} size="sm" />
          <span className="ai-th-who">
            <b>
              <bdi>{who}</bdi>
            </b>
            <small className={c.phone ? 'ltr' : ''}>{c.phone ?? t(`messages.ch.${c.channel}`)}</small>
          </span>
          <button type="button" className="ai-info-btn" aria-expanded={info} aria-label={t('messages.thread.info')} title={t('messages.thread.info')} onClick={() => onInfo(!info)}>
            <Icon name="user" />
          </button>
        </header>
        {c.mode === 'ai' ? (
          // Dellal off: nobody answers this chat unless the team does (owner's review, 12 Dec 2026)
          <div className={`ai-mode ${off ? 'handoff' : 'ai'}`}>
            <span>
              <Icon name={off ? 'alert' : 'sparkles'} />
              <span>
                {off ? (
                  t('messages.thread.modeOff', { name })
                ) : (
                  <>
                    {t('messages.thread.modeAi', { name })} <span className="ai-hide-s">{t('messages.thread.modeAiHint')}</span>
                  </>
                )}
              </span>
            </span>
            <button type="button" className="btn small" disabled={mode.isPending} onClick={() => mode.mutate({ id, mode: 'human' })}>
              {t('messages.thread.takeOver')}
            </button>
          </div>
        ) : (
          <div className={`ai-mode ${c.mode}`}>
            <span>
              <Icon name={c.mode === 'handoff' ? 'alert' : 'user'} />
              {c.mode === 'handoff' ? (c.handoffReason ? t('messages.thread.handoffBar', { name, reason: c.handoffReason }) : t('messages.mode.handoff')) : t('messages.thread.modeHuman', { name })}
            </span>
            <button type="button" className="btn small" disabled={mode.isPending} onClick={() => mode.mutate({ id, mode: 'ai' })}>
              <Icon name="sparkles" /> {t('messages.thread.giveBack', { name })}
            </button>
          </div>
        )}
        <Bubbles
          messages={messages}
          name={name}
          page={page}
          foot={(m) => (
            <>
              <LahjaFix m={m} name={name} />
              <VoiceRead m={m} />
            </>
          )}
        />
        <Composer value={body} onChange={setBody} onSend={submit} placeholder={t('messages.thread.write')} busy={reply.isPending} disabled={win === 'closed'}>
          {win === 'closed' && c.lastCustomerAt && (
            <p className="ai-window closed" role="note">
              <Icon name="xcircle" />
              <span>{t('messages.thread.window24')}</span>
            </p>
          )}
          {win === 'human' && (
            <p className="ai-window" role="note">
              <Icon name="user" />
              <span>{t('messages.thread.windowHuman', { name })}</span>
            </p>
          )}
          {adOpen && c.adWindowUntil && (
            <p className="ai-window" role="note">
              <Icon name="clock" />
              <span>{t('messages.thread.windowAd', { when: shortWhen(c.adWindowUntil) })}</span>
            </p>
          )}
        </Composer>
      </section>
      <aside className="ai-side" aria-label={t('messages.side.customer')}>
        <div className="ai-side-h">
          <h3>{t('messages.side.customer')}</h3>
          <button type="button" className="ai-side-x" onClick={() => onInfo(false)} aria-label={t('common.close')} title={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="ai-side-id">
          <Avatar name={who} ch={c.channel} photo={c.customerPhoto} size="lg" />
          <span>
            <b>
              <bdi>{who}</bdi>
            </b>
            <small>{t(`messages.ch.${c.channel}`)}</small>
          </span>
        </div>
        <dl className="ai-kv">
          <dt>{t('messages.side.phone')}</dt>
          <dd className="ltr">{c.phone ?? '—'}</dd>
          {c.source && (
            <>
              <dt>{t('messages.side.source')}</dt>
              <dd>{c.source}</dd>
            </>
          )}
          {customer && (
            <>
              <dt>{t('messages.side.history')}</dt>
              <dd>{t('messages.side.historyV', { orders: customer.orders, delivered: customer.delivered, returned: customer.returned })}</dd>
            </>
          )}
          {customer?.blacklisted && (
            <>
              <dt />
              <dd>
                <span className="badge t-bad">{t('messages.side.blacklisted')}</span>
              </dd>
            </>
          )}
          {c.assignedName && (
            <>
              <dt>{t('messages.side.assigned')}</dt>
              <dd>{c.assignedName}</dd>
            </>
          )}
        </dl>
        <div className="dl-side-orders-h">
          <h4>{t('messages.side.orders')}</h4>
          {/* the order the customer gives in this chat, typed by the person who answers (the Community manager): linked
              to the chat, its channel the chat's; it goes to the confirmation like any order (owner's choice, 25 Nov 2026) */}
          {c.channel !== 'test' && has('confirmation', 'cm') && rightOn('act:orders.create') && (
            <button
              type="button"
              className="btn small ok"
              onClick={() =>
                openOrderForm({
                  prefill: {
                    customerName: c.customerName ?? '',
                    phone: c.phone ?? '',
                    channel: CHAT_ORDER_CHANNEL[c.channel] ?? 'facebook',
                    conversationId: c.id,
                  },
                  onSaved: () => q.refetch(),
                })
              }
            >
              <Icon name="plus" /> {t('messages.side.createOrder')}
            </button>
          )}
        </div>
        {!orders.length ? (
          <p className="muted small" style={{ margin: 0 }}>
            {t('messages.side.noOrder')}
          </p>
        ) : (
          orders.map((o) => (
            <button key={o.id} type="button" className={`dl-order-card ${o.id === c.orderId ? 'on' : ''}`} onClick={() => openOrder(o.id)}>
              <b className="ltr">{o.ref}</b>
              <span className="ltr">{da(o.total)}</span>
              <span>{o.followStatus ? <StatusBadge kind="follow" status={o.followStatus} /> : <StatusBadge kind="conf" status={o.confStatus} />}</span>
              {o.id === c.orderId && o.byDellal && (
                <small>
                  <Icon name="sparkles" /> {t('messages.side.byDellal', { name })}
                </small>
              )}
            </button>
          ))
        )}
      </aside>
    </>
  );
}

// ---------------------------------------------------------------- tester
function Tester() {
  const { t } = useTranslation();
  const [data, setData] = useState<{ messages: any[]; demo: boolean; platform?: boolean } | null>(null);
  const [body, setBody] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const send = useAction('dellal.test', { silent: false, onDone: (r) => (setData(r), setPending(null)) });
  const init = useRpc('dellal.test', {});
  const st = useRpc('dellal.inbox', { limit: 1 });
  const shown = data ?? init.data ?? null;
  const name = st.data?.name ?? 'Dellal';
  const quick = t('messages.tester.quick', { returnObjects: true }) as string[];
  const row = useEdges<HTMLDivElement>([quick.length]);
  // show the customer's message at once (an answer from Claude can take a while); give the text back if it failed
  useEffect(() => {
    if (!send.isPending && pending) {
      if (send.isError) setBody(pending);
      setPending(null);
    }
  }, [send.isPending]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = (text = body) => {
    const v = text.trim();
    if (!v || send.isPending) return;
    setPending(v);
    setBody('');
    send.mutate({ body: v });
  };
  /** a photo as the customer (with the words in the box): Dellal reads it like a real customer's */
  const submitPhoto = async (file: File) => {
    if (send.isPending) return;
    const v = body.trim();
    try {
      const photo = await chatPhoto(file);
      setPending(v ? `📷 ${v}` : '📷');
      setBody('');
      send.mutate({ body: v, photo });
    } catch {
      toast(t('messages.photo.notImage'), 'bad');
    }
  };
  return (
    <Card title={t('messages.tester.title', { name })}>
      <div className="ai-try">
        <div className="ai-try-in">
          <div className="ai-try-side">
            <p className="muted">{t('messages.tester.help', { name })}</p>
            {shown?.demo && <div className="warnbox">{t(backend.kind === 'demo' ? 'messages.tester.demoPreview' : shown.platform ? 'messages.tester.demoPilot' : 'messages.tester.demoNoKey', { name })}</div>}
            {shown && !shown.demo && backend.kind === 'demo' && (
              <div className="okbox" style={{ fontWeight: 500 }}>
                {t('messages.tester.inPage', { name })}
              </div>
            )}
            <div className="ai-tips">
              <h3>{t('ai.try')}</h3>
              {quick.map((x) => (
                <button key={x} type="button" dir="auto" disabled={send.isPending} onClick={() => submit(x)}>
                  <Icon name="chat" />
                  {x}
                </button>
              ))}
            </div>
          </div>
          <div className="ai-phone">
            <div className="ai-phone-h">
              <span className="ai-face on" aria-hidden="true">
                <Icon name="chat" />
                <i />
              </span>
              <b>{name}</b>
              <span className="ai-tag">{t('ai.test')}</span>
              <button type="button" className="btn small ghost" title={t('messages.tester.reset')} aria-label={t('messages.tester.reset')} disabled={send.isPending} onClick={() => send.mutate({ reset: true })}>
                <Icon name="refresh" />
                <span className="ai-hide-s">{t('messages.tester.reset')}</span>
              </button>
            </div>
            {init.isLoading ? <Loading /> : <Bubbles messages={shown?.messages ?? []} name={name} pending={pending} foot={(m) => <LahjaFix m={m} name={name} />} />}
            <Composer value={body} onChange={setBody} onSend={() => submit()} placeholder={t('messages.tester.write')} busy={send.isPending} onPhoto={(f) => void submitPhoto(f)}>
              <div className="ai-quick" ref={row}>
                {quick.map((x) => (
                  <button key={x} type="button" dir="auto" disabled={send.isPending} onClick={() => submit(x)}>
                    {x}
                  </button>
                ))}
              </div>
            </Composer>
          </div>
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- results
function Results() {
  const { t } = useTranslation();
  const [days, setDays] = useState(7);
  const q = useRpc('dellal.stats', { days });
  const name = useRpc('dellal.inbox', { limit: 1 }).data?.name ?? 'Dellal';
  const s = q.data;
  return (
    <Card title={t('messages.results.title', { name })} actions={<PeriodSwitch value={days} onChange={setDays} />}>
      {q.isLoading ? (
        <Loading />
      ) : q.error || !s ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="ai-results">
          <Kpis>
            <Kpi icon="chat" label={t('messages.results.conversations')} value={n(s.conversations)} sub={t('messages.results.messages', { a: n(s.customerMessages), b: n(s.agentMessages) })} />
            <Kpi icon="receipt" label={t('messages.results.orders', { name })} value={n(s.orders)} sub={da(s.amount)} tone="ok" />
            <Kpi icon="sparkles" label={t('messages.results.conversion')} value={`${String(s.conversion).replace('.', ',')} %`} />
            <Kpi icon="users" label={t('messages.results.handed')} value={n(s.handed)} tone={s.handed ? 'warn' : undefined} />
          </Kpis>
          <Kpis>
            <Kpi icon="check" label={t('messages.results.confirmed')} value={n(s.confirmed)} />
            <Kpi icon="truck" label={t('messages.results.delivered')} value={n(s.delivered)} rate={s.orders ? s.delivered / s.orders : null} />
          </Kpis>
          <p className="muted small">{t('messages.results.note', { name })}</p>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- settings (admin)
/** What this form may still type: the AI's key (not on Pilotix's server). Nothing of Meta: it all comes from Pilot AI › Comptes. */
type Secret = 'ai';

function Settings() {
  const q = useRpc('dellal.settings.get', {});
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  return <SettingsForm key={JSON.stringify(q.data.settings)} data={q.data} />;
}

function SettingsForm({ data }: { data: NonNullable<ReturnType<typeof useRpc<'dellal.settings.get'>>['data']> }) {
  const { t } = useTranslation();
  const [f, setF] = useState(data.settings);
  const [sec, setSec] = useState<Partial<Record<Secret, string | null>>>({});
  const save = useAction('dellal.settings.save', {
    success: t('messages.settings.saved'),
    onDone: (r) => {
      setSec({});
      if (r.aiTest) toast(r.aiTest.ok ? t('messages.settings.aiOk') : r.aiTest.message ?? 'IA', r.aiTest.ok ? 'ok' : 'bad');
    },
  });
  // a new verify token (P1-04c2): the settings are read again, so the form starts over — only when nothing is left unsaved
  const rotate = useAction('dellal.rotateVerifyToken', { success: t('messages.settings.rotated') });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });
  const base = serverUrl() || (backend.kind === 'demo' ? 'https://votre-serveur.dz' : window.location.origin);
  const tiktokUrl = `${shopApi(base)}/hooks/tiktok?key=${f.verifyToken}`;
  const dirty = JSON.stringify(f) !== JSON.stringify(data.settings) || Object.values(sec).some((v) => v !== undefined && v !== '');
  const secret = (k: Secret, label: string, ph: string) => (
    <Field
      label={label}
      hint={
        data.has[k] ? (
          <span>
            ✓ {t('messages.settings.saved1')}{' '}
            <button type="button" className="linkbtn" onClick={() => setSec({ ...sec, [k]: null })}>
              {sec[k] === null ? t('messages.settings.willRemove') : t('messages.settings.remove')}
            </button>
          </span>
        ) : undefined
      }
    >
      <input className="ltr" type="password" autoComplete="new-password" value={sec[k] ?? ''} placeholder={data.has[k] ? t('messages.settings.keep') : ph} onChange={(e) => setSec({ ...sec, [k]: e.target.value })} />
    </Field>
  );
  const submit = () => save.mutate({ ...f, secrets: sec as Record<Secret, string | null> });
  return (
    <>
      <Card title={t('messages.settings.sell', { name: f.name })}>
        <label className="dl-switch">
          <input type="checkbox" checked={f.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          <span>
            <b>{t('messages.settings.enabled', { name: f.name })}</b>
            <small>{t('messages.settings.enabledHint')}</small>
          </span>
        </label>
        <div className="dl-vers" role="radiogroup" aria-label={t('messages.settings.version')}>
          {(['001', 'full'] as const).map((v) => (
            <label key={v} className={`dl-ver ${f.version === v ? 'on' : ''}`}>
              <input type="radio" name="dl-version" checked={f.version === v} onChange={() => set('version', v)} />
              <Icon name={v === '001' ? 'phone' : 'list'} />
              <b>{t(`messages.settings.v.${v}`)}</b>
              <small>{t(`messages.settings.v.${v}Hint`, { name: f.name })}</small>
            </label>
          ))}
        </div>
        <div className="grid2">
          <Field label={t('messages.settings.name')} hint={t('messages.settings.nameHint')}>
            <input value={f.name} maxLength={DELLAL_LIMITS.nameMax} onChange={(e) => set('name', e.target.value)} />
          </Field>
          {f.version === 'full' && (
            <Field label={t('messages.settings.ordersTo')}>
              <select value={f.ordersTo} onChange={(e) => set('ordersTo', e.target.value as typeof f.ordersTo)}>
                <option value="new">{t('messages.settings.ordersNew')}</option>
                <option value="confirmed">{t('messages.settings.ordersConfirmed')}</option>
              </select>
            </Field>
          )}
          <Field label={t('messages.settings.tone')} wide>
            <input value={f.tone} maxLength={DELLAL_LIMITS.toneMax} onChange={(e) => set('tone', e.target.value)} />
          </Field>
          <Field label={t('messages.settings.languages')} wide>
            <input value={f.languages} maxLength={DELLAL_LIMITS.languagesMax} onChange={(e) => set('languages', e.target.value)} />
          </Field>
          <Field label={t('messages.settings.followUp')} hint={t('messages.settings.followUpHint')}>
            <select value={f.followUpHours} onChange={(e) => set('followUpHours', Number(e.target.value))}>
              <option value={0}>{t('messages.settings.never')}</option>
              {[1, 2, 3, 6, 12, 20].map((h) => (
                <option key={h} value={h}>
                  {t('messages.settings.afterH', { count: h })}
                </option>
              ))}
            </select>
          </Field>
          {f.followUpHours > 0 && (
            <Field label={t('messages.settings.followUps')} hint={t('messages.settings.followUpsHint')}>
              <select value={Math.min(f.followUps ?? 2, 2)} onChange={(e) => set('followUps', Number(e.target.value))}>
                {[1, 2].map((k) => (
                  <option key={k} value={k}>
                    {t(`messages.settings.followUps${k}`)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label={t('messages.settings.autoOrder')} hint={t('messages.settings.autoOrderHint', { name: f.name })}>
            <select value={f.autoOrderMinutes} onChange={(e) => set('autoOrderMinutes', Number(e.target.value))}>
              <option value={0}>{t('messages.settings.never')}</option>
              {[10, 20, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {t('messages.settings.afterMin', { count: m })}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('messages.settings.model')} hint={t('messages.settings.modelHint')}>
            <select value={f.model} onChange={(e) => set('model', e.target.value as typeof f.model)}>
              {data.models.map((m) => (
                <option key={m} value={m}>
                  {t(`messages.settings.models.${m}`, { defaultValue: m })}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <label className="dl-switch">
          <input type="checkbox" checked={f.nightReplies} onChange={(e) => set('nightReplies', e.target.checked)} />
          <span>
            <b>{t('messages.settings.night')}</b>
            <small>{t('messages.settings.nightHint')}</small>
          </span>
        </label>
        <label className="dl-switch">
          <input type="checkbox" checked={f.photos !== false} onChange={(e) => set('photos', e.target.checked)} />
          <span>
            <b>{t('messages.settings.photos')}</b>
            <small>{t('messages.settings.photosHint', { name: f.name })}</small>
          </span>
        </label>
        <label className="dl-switch">
          <input type="checkbox" checked={f.allowDiscount} onChange={(e) => set('allowDiscount', e.target.checked)} />
          <span>
            <b>{t('messages.settings.discount')}</b>
            <small>{t('messages.settings.discountHint')}</small>
          </span>
        </label>
      </Card>

      <Card title={t('messages.settings.knows')}>
        <p className="muted small">{t('messages.settings.knowsHelp', { name: f.name })}</p>
        <Field label={t('messages.settings.notes')} hint={t('messages.settings.notesHint')} wide>
          <textarea rows={5} maxLength={DELLAL_LIMITS.notesMax} value={f.notes} placeholder={t('messages.settings.notesPh')} onChange={(e) => set('notes', e.target.value)} />
        </Field>
        <Field label={t('messages.settings.handoff')} hint={t('messages.settings.handoffHint')} wide>
          <textarea rows={4} maxLength={DELLAL_LIMITS.handoffTopicsMax} value={f.handoffTopics} onChange={(e) => set('handoffTopics', e.target.value)} />
        </Field>
        <div className="grid2">
          <Field
            label={t('messages.settings.service')}
            hint={`${t('messages.settings.serviceHint', { name: f.name })} ${data.savPhone ? t('messages.settings.serviceSav', { sav: data.savPhone.replace(/ /g, ' ') }) : t('messages.settings.serviceNone')}`}
          >
            <input className="ltr" type="tel" inputMode="tel" maxLength={DELLAL_LIMITS.servicePhoneMax} value={f.servicePhone} placeholder={data.savPhone || '0550 11 22 33'} onChange={(e) => set('servicePhone', e.target.value.replace(/[^\d\s+().-]/g, ''))} />
          </Field>
        </div>
      </Card>

      <Card title={t('messages.settings.darija')} help={t('messages.settings.darijaHelp', { name: f.name })}>
        <p className="muted small">{t('messages.settings.darijaIntro', { name: f.name })}</p>
        <Field label={t('messages.settings.darijaPrefer')} hint={t('messages.settings.darijaPreferHint')} wide>
          <textarea rows={5} maxLength={DELLAL_LIMITS.darijaMax} className="ltr" value={f.darijaPrefer} placeholder={t('messages.settings.darijaPreferPh')} onChange={(e) => set('darijaPrefer', e.target.value)} />
        </Field>
        <Field label={t('messages.settings.darijaAvoid')} hint={t('messages.settings.darijaAvoidHint')} wide>
          <textarea rows={4} maxLength={DELLAL_LIMITS.darijaMax} className="ltr" value={f.darijaAvoid} placeholder={t('messages.settings.darijaAvoidPh')} onChange={(e) => set('darijaAvoid', e.target.value)} />
        </Field>
      </Card>

      <LahjaCard name={f.name} />

      {/* on Pilotix's server the AI is Pilotix's (Pilot AI, run from the control room): nothing to set in a shop (nor in its preview) */}
      {!data.platform && backend.kind !== 'demo' && (
        <Card title={t('messages.settings.ai')} help={t('messages.settings.aiHelp')}>
          {secret('ai', t('messages.settings.aiKey'), 'sk-ant-…')}
          {!data.has.ai && <p className="muted small">{t('messages.settings.aiNone', { name: f.name })}</p>}
        </Card>
      )}

      <Card title={t('messages.settings.channels')}>
        <h3 className="dl-h3">
          <ChannelBadge ch="messenger" /> <ChannelBadge ch="instagram" /> {t('messages.settings.pageTitle')}
        </h3>
        <LinkedPage page={data.page} old={data.has.pageToken} />
        {/* Instagram's answers ride on the linked Facebook account's key (every customer answered), a key connected here
            before, or the Page alone (only the accounts with a role in Pilotix's Meta app, until Meta approves it) */}
        {data.page?.igUsername && (
          <p className="muted small">
            <bdi>{data.has.igToken ? t('messages.settings.igAll', { user: data.page.igUsername, name: f.name }) : t('messages.settings.igSome', { user: data.page.igUsername, name: f.name })}</bdi>
          </p>
        )}
        <h3 className="dl-h3">
          <ChannelBadge ch="whatsapp" /> {t('messages.ch.whatsapp')}
        </h3>
        {/* the boutique's WhatsApp number is connected in Pilot AI › Comptes too (Meta's window for a number) */}
        <LinkedLine ok={data.has.waToken && !!f.whatsappPhoneId} text={data.has.waToken && f.whatsappPhoneId ? t('messages.settings.waLinked', { phone: f.whatsappPhone || f.whatsappPhoneId }) : t('messages.settings.waNone')} hint={t('messages.settings.waWhere')} action={data.has.waToken && f.whatsappPhoneId ? t('messages.settings.pageChange') : t('messages.settings.waLink')} />
        <h3 className="dl-h3">
          <ChannelBadge ch="tiktok" /> {t('messages.ch.tiktok')}
        </h3>
        <p className="muted small">{t('messages.settings.tiktokHelp')}</p>
        <Field label={t('messages.settings.tiktokUrl')} hint={dirty ? t('messages.settings.rotateSaveFirst') : undefined}>
          <CopyCode code={tiktokUrl} />
        </Field>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <ConfirmButton className="btn small danger" disabled={rotate.isPending || dirty} question={t('messages.settings.rotateConfirm')} onConfirm={() => rotate.mutate({})}>
            {t('messages.settings.rotate')}
          </ConfirmButton>
        </div>
        {backend.kind === 'demo' && <p className="muted small">{t('messages.settings.demo')}</p>}
      </Card>

      <SaveBar dirty={dirty} busy={save.isPending} disabled={f.name.trim().length < 2} onSave={submit} label={t('messages.settings.save')} />
    </>
  );
}
