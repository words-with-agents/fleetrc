<script setup lang="ts">
// `::fleetrc-hero`: the headline and the pitch, a prompt for agents and an install line for people, and the ways in,
// beside a fleet: one manifest, and the machines that take its skills when an agent session starts there.

const slots = useSlots()

const tabs = [
  { slot: 'agents', label: 'For agents' },
  { slot: 'humans', label: 'For humans' },
].filter(tab => slots[tab.slot])
const tab = ref(tabs[0]?.slot)

const tabIds = useId()
const tabButtons = ref<HTMLButtonElement[]>([])

// Arrow keys, Home and End move between tabs, as the ARIA tabs pattern does.
function onTabKey(event: KeyboardEvent, index: number) {
  const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key]
  if (next === undefined) return
  event.preventDefault()
  const target = (next + tabs.length) % tabs.length
  tab.value = tabs[target]!.slot
  tabButtons.value[target]?.focus()
}

// The machines in the README's example manifest, each with the agents it runs and how it syncs.
const machines = [
  { name: 'laptop', agents: ['claude-code', 'codex', 'cursor'], via: 'session start' },
  { name: 'vps2', agents: ['claude-code', 'codex'], via: 'session start' },
  { name: 'ci-runner', agents: ['no agent'], via: 'timer, */30 * * * *' },
]
const skills = ['nuxt', 'nuxt-ui', 'ag-grid', 'review']
</script>

<template>
  <section class="fleetrc-hero">
    <div class="fleetrc-hero-copy">
      <slot />

      <div v-if="tabs.length" class="fr-hero-tabs">
        <div role="tablist" aria-label="Start with fleetrc" class="fr-hero-tablist">
          <button
            v-for="(item, index) in tabs"
            :id="`${tabIds}-tab-${item.slot}`"
            :key="item.slot"
            ref="tabButtons"
            type="button"
            role="tab"
            class="fr-hero-tab"
            :aria-selected="tab === item.slot"
            :aria-controls="`${tabIds}-panel-${item.slot}`"
            :tabindex="tab === item.slot ? 0 : -1"
            @click="tab = item.slot"
            @keydown="onTabKey($event, index)"
          >
            {{ item.label }}
          </button>
        </div>
        <div
          v-for="item in tabs"
          v-show="tab === item.slot"
          :id="`${tabIds}-panel-${item.slot}`"
          :key="item.slot"
          role="tabpanel"
          class="fr-hero-panel docs-content"
          :aria-labelledby="`${tabIds}-tab-${item.slot}`"
        >
          <slot :name="item.slot" />
        </div>
      </div>

      <div class="fleetrc-hero-links">
        <UButton to="/guide/installation" color="primary" size="lg" trailing-icon="i-lucide-arrow-right">
          Get started
        </UButton>
        <UButton to="https://github.com/words-with-agents/fleetrc" target="_blank" color="neutral" variant="outline" size="lg" icon="i-simple-icons-github">
          GitHub
        </UButton>
      </div>
    </div>

    <figure class="fr-fleet" aria-label="One manifest, synced to three machines">
      <div class="fr-manifest">
        <span class="fr-file">.fleetrc/manifest.json</span>
        <ul class="fr-skills">
          <li v-for="skill in skills" :key="skill">
            {{ skill }}
          </li>
        </ul>
      </div>

      <ol class="fr-machines">
        <li v-for="(machine, index) in machines" :key="machine.name" class="fr-machine" :style="{ '--fr-i': index }">
          <span class="fr-link" aria-hidden="true" />
          <div class="fr-machine-body">
            <div class="fr-machine-head">
              <span class="fr-machine-name">{{ machine.name }}</span>
              <span class="fr-synced">synced</span>
            </div>
            <div class="fr-machine-meta">
              <span>{{ machine.agents.join(' · ') }}</span>
              <span class="fr-via">{{ machine.via }}</span>
            </div>
          </div>
        </li>
      </ol>
    </figure>
  </section>
</template>

<style scoped>
.fleetrc-hero {
  display: grid;
  /* minmax(0, …) so a long line in a code block scrolls inside its frame instead of widening the column. */
  grid-template-columns: minmax(0, 1fr);
  gap: 2.5rem;
  align-items: center;
  width: 100%;
  max-width: 76rem;
  margin-inline: auto;
  padding: 2.5rem 1rem 3.5rem;
}

@media (min-width: 40rem) {
  .fleetrc-hero {
    padding-inline: 1.5rem;
  }
}

@media (min-width: 64rem) {
  .fleetrc-hero {
    grid-template-columns: minmax(0, 1fr) minmax(0, 0.95fr);
    gap: 4rem;
    padding-block: 4.5rem 4rem;
  }
}

/* ---- Copy ---- */

.fleetrc-hero-copy :deep(h1) {
  max-width: 20ch;
  color: var(--ui-text-highlighted);
  font-size: clamp(2.25rem, 4.5vw, 3.25rem);
  font-weight: 600;
  line-height: 1.05;
  letter-spacing: -0.03em;
  text-wrap: balance;
}

.fleetrc-hero-copy > :deep(p) {
  max-width: 60ch;
  margin-top: 1.25rem;
  color: var(--ui-text-muted);
  font-size: 1.125rem;
  text-wrap: pretty;
}

/* The audience switch and its snippet share one frame, drawn like the docs' code frames: the switch is the frame's
   header, and the code block or install tabs inside drop their own frame. */
.fr-hero-tabs {
  --fr-frame-border: color-mix(in oklab, var(--ui-primary) 20%, var(--ui-border));
  position: relative;
  max-width: 36rem;
  margin-top: 1.75rem;
  overflow: hidden;
  border: 1px solid var(--fr-frame-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-muted);
}

.fr-hero-tablist {
  display: flex;
  gap: 0.125rem;
  padding: 0.375rem;
  border-bottom: 1px solid var(--fr-frame-border);
}

.fr-hero-tab {
  padding: 0.3125rem 0.75rem;
  border-radius: 0.4375rem;
  color: var(--ui-text-muted);
  font-size: 0.8125rem;
  font-weight: 500;
  cursor: pointer;
  transition: color 0.15s, background-color 0.15s, box-shadow 0.15s;
}

@media (hover: hover) {
  .fr-hero-tab:hover {
    color: var(--ui-text-highlighted);
  }
}

.fr-hero-tab[aria-selected="true"] {
  background: var(--ui-bg);
  color: var(--ui-text-highlighted);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--ui-primary) 35%, var(--ui-border));
}

.fr-hero-tabs .fr-hero-panel > :deep(*) {
  margin-block: 0;
}

.fr-hero-panel :deep(:is(.ck, .ct)) {
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.fr-hero-tabs .fr-hero-panel :deep(:is(.ck, .ct))::before {
  display: none;
}

/* The prompt's "text" label says nothing, so its bar leaves the code and its copy button sits at the right end of the
   audience switch. `--_ck-bar` is comark-ui's bar height, which also sets the space above the code. */
.fr-hero-panel :deep(.ck-title) {
  display: none;
}

.fr-hero-panel > :deep(div.ck) {
  --_ck-bar: 0.375rem;
  position: static;
}

.fr-hero-panel > :deep(div.ck) > .ck-bar {
  --_comark-border: transparent;
  top: 0;
  right: 0;
  left: auto;
  height: calc(2 * 0.375rem + 1.8125rem);
  padding: 0 0.375rem;
  background: transparent;
}

/* The agent prompt is prose for copying, so it wraps instead of scrolling out of the box. */
.fr-hero-panel :deep(pre) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.fleetrc-hero-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 1.75rem;
}

/* ---- The fleet: the manifest on top, a line down to each machine, and each machine marked synced in turn. ---- */

.fr-fleet {
  display: grid;
  gap: 1rem;
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.8125rem;
}

.fr-manifest,
.fr-machine-body {
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 2);
  background: var(--ui-bg-muted);
}

.fr-manifest {
  padding: 0.875rem 1rem;
  border-color: color-mix(in oklab, var(--ui-primary) 40%, var(--ui-border));
}

.fr-file {
  color: var(--ui-text-highlighted);
  font-weight: 600;
}

.fr-skills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  margin-top: 0.625rem;
}

.fr-skills li {
  padding: 0.125rem 0.5rem;
  border-radius: 999px;
  background: color-mix(in oklab, var(--ui-primary) 12%, transparent);
  color: var(--ui-text);
}

.fr-machines {
  display: grid;
  gap: 0.625rem;
  padding-left: 1.5rem;
}

.fr-machine {
  position: relative;
}

/* The line from the manifest down the left edge, and a branch into each machine. */
.fr-link {
  position: absolute;
  top: -0.625rem;
  bottom: 50%;
  left: -1rem;
  width: 1rem;
  border-bottom: 1px solid var(--ui-border-accented);
  border-left: 1px solid var(--ui-border-accented);
  border-bottom-left-radius: 0.5rem;
}

.fr-machine:first-child .fr-link {
  top: -1rem;
}

.fr-machine-body {
  padding: 0.625rem 0.875rem;
}

.fr-machine-head,
.fr-machine-meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.25rem 1rem;
}

.fr-machine-name {
  color: var(--ui-text-highlighted);
  font-weight: 600;
}

.fr-machine-meta {
  margin-top: 0.25rem;
  color: var(--ui-text-muted);
}

.fr-via {
  color: var(--ui-text-dimmed);
}

.fr-synced {
  color: var(--ui-success);
}

.fr-synced::before {
  content: "";
  display: inline-block;
  width: 0.5rem;
  height: 0.5rem;
  margin-right: 0.375rem;
  border-radius: 50%;
  background: currentColor;
}

/* Each machine syncs in turn, then the cycle starts again. Only opacity moves. */
@media (prefers-reduced-motion: no-preference) {
  .fr-synced {
    animation: fr-sync 6s ease-out calc(var(--fr-i) * 0.6s) infinite;
  }
}

@keyframes fr-sync {
  0%,
  8% {
    opacity: 0.25;
  }

  16%,
  100% {
    opacity: 1;
  }
}
</style>
