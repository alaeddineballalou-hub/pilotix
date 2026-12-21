// A service seller's leads (the owner, 21 Dec 2026: « Leads » instead of « Commandes » for a training centre, a school,
// a practice, a salon): each lead goes À filtrer › Qualifiés › RDV › Négociation › Terminé (« Closé » = the person paid,
// or « Perdu »). Its score comes from its answers to the boutique's filter questions (shared leadsflow.ts): green goes
// straight to the closer, red goes out, orange is called by a filter agent. Every change is written down (who, when).
// A Meta lead form's lead of a service seller becomes one of these instead of an order (leads.svc_lead_id).
// New tables and one new column: nothing already there changes. Safe to run on any server (IF NOT EXISTS).
export default `
CREATE TABLE IF NOT EXISTS svc_leads (
  id             bigserial   PRIMARY KEY,
  name           text        NOT NULL DEFAULT '',
  phone          text        NOT NULL,
  source         text        NOT NULL DEFAULT 'manual',  -- meta | manual | site
  source_note    text        NOT NULL DEFAULT '',        -- the form's name, the ad's
  meta_lead_id   bigint,                                 -- leads.id (Marketing › Formulaires)
  answers        jsonb       NOT NULL DEFAULT '{}',      -- question id → answer id (settings 'leadsflow')
  form_answers   jsonb       NOT NULL DEFAULT '[]',      -- what the person typed in the form, shown to the agents
  score          integer     NOT NULL DEFAULT 0,
  color          text        NOT NULL DEFAULT 'orange',
  stage          text        NOT NULL DEFAULT 'filtre',
  state          text        NOT NULL DEFAULT 'new',
  tries          smallint    NOT NULL DEFAULT 0,         -- calls without an answer, in its step
  call_at        timestamptz,                            -- « Rappeler à 18:00 »
  note           text        NOT NULL DEFAULT '',
  lost_reason    text        NOT NULL DEFAULT '',        -- « Non qualifié » or « Perdu »: why
  qualified_by   bigint,                                 -- the filter agent (NULL with qualified_at: by itself, all green)
  qualified_at   timestamptz,
  closer_id      bigint,                                 -- who fixed the RDV
  rdv_at         timestamptz,
  rdv_session_id bigint,                                 -- rdv_sessions.id (a training's session), or NULL (a day and an hour)
  agent_id       bigint,                                 -- the last person who handled it
  stage_at       timestamptz NOT NULL DEFAULT now(),     -- when it came into its step
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT svc_leads_stage_check CHECK (stage IN ('filtre', 'qualifie', 'rdv', 'nego', 'closed', 'lost')),
  CONSTRAINT svc_leads_state_check CHECK (state IN ('new', 'in_progress', 'unqualified')),
  CONSTRAINT svc_leads_color_check CHECK (color IN ('green', 'orange', 'red')),
  CONSTRAINT svc_leads_source_check CHECK (source IN ('meta', 'manual', 'site'))
);
CREATE INDEX IF NOT EXISTS svc_leads_step ON svc_leads (stage, state, created_at DESC);
CREATE INDEX IF NOT EXISTS svc_leads_phone ON svc_leads (phone);
CREATE INDEX IF NOT EXISTS svc_leads_rdv ON svc_leads (rdv_at) WHERE stage = 'rdv';

CREATE TABLE IF NOT EXISTS svc_lead_events (
  id       bigserial   PRIMARY KEY,
  lead_id  bigint      NOT NULL REFERENCES svc_leads(id) ON DELETE CASCADE,
  at       timestamptz NOT NULL DEFAULT now(),
  by_id    bigint,                                       -- NULL: Pilotix by itself
  kind     text        NOT NULL,                         -- created | answer | no_answer | callback | qualified | unqualified | reopened | rdv | lost | note
  data     jsonb       NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS svc_lead_events_lead ON svc_lead_events (lead_id, at);

ALTER TABLE leads ADD COLUMN IF NOT EXISTS svc_lead_id bigint;
`;
