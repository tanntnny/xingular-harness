# ADR-0094: Optional built-in plugins and the capability request

## Decision

A built-in plugin may ship dormant and say so in data: `PluginDescriptor.optional` carries a one-line `useWhen`, a `risk`, the plugins it `requires`, and how it is enabled (`attach`, the plugin switch, or `setup`, a step only a person takes). Whether it could work now is `BuiltinPluginModule.availability`, which spawns nothing and asks nothing. No new noun and no new store: the attachment store (`INV-PLG-6`) stays the only record of what is on.

An attended agent asks for such a plugin with `request_capability`. The call raises a question card, not an approval: Enable, Not now, Don't ask again. A question carries choices, and nothing in the Harness answers one automatically, so Full Permission and remembered grants cannot enable a plugin on the agent's behalf. Enable switches the plugin on everywhere through the `plugins.attach` path. Don't ask again is an explicit global off; a narrower agent or project off wins and is reported, never overridden. The tool is offered only to a person's own attended top-level reply.

A run's capability set is frozen, so the plugin applies from the next run. The Harness queues one fixed follow-up on the live session when the reply that asked completes, and drops it if that reply was stopped, failed, or was not the one that asked. A run the Harness started this way cannot queue another.

Contribution switches are strict in the same change. An empty resolved `contributions` list means nothing is on; only a set marked `unfiltered`, from a host that resolves none, passes every world tool. Default-off world tools are only safe on that basis.

## Consequences

The request tool's description lists the optional ids from the release, never from the person's switches, so the system prompt prefix changes once and then stays stable. Its cache effect has to be measured with real requests (`INV-PRM-8`). A card is not authentication against a host that can call the run's methods, the same as an approval. The opt-out in-process terminal runtime does not offer the tool (D-36). `rea` and `lessons` are the first optional plugins; `desktop` and a slide-design plugin follow.
