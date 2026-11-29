# Excalidraw examples: patterns and anti-patterns

Read a pattern before you draw a diagram of that kind, and check your scene against the anti-patterns.
Patterns are real public diagrams, copied unchanged from their source. Each keeps its
source's licence. The anti-patterns are generated from one MIT-licensed pattern (0557, the feedback loop), each
breaking one rule on purpose. The real-world sightings listed below are links only: their repositories state no
licence, so their files are not copied here.

## Patterns

| File | Shows | Elements | Arrows | Bound arrows | Labelled text | Licence | Source |
|---|---|---|---|---|---|---|---|
| `patterns/01-deployment-topology.excalidraw` | Cluster, node and pod topology. Containers hold their labels and arrows bind to the boxes. | 166 | 18 | 9 | 50 | Apache-2.0 | [ardanlabs/service6-video](https://github.com/ardanlabs/service6-video/blob/HEAD/class.excalidraw) |
| `patterns/02-command-sequence-elbows.excalidraw` | A user-code to robot command flow with elbow arrows between lanes and a queue box. | 96 | 27 | 27 | 34 | MIT | [Plc-RoboConnect/RoboConnect](https://github.com/Plc-RoboConnect/RoboConnect/blob/HEAD/docs/robo_connect_mkdocs/docs/images/CommandExecution.excalidraw) |
| `patterns/03-entity-relationship-graph.excalidraw` | A schema graph of entities with labelled relationship arrows (ASSIGNED_TO, CREATED_BY). | 69 | 18 | 18 | 30 | Apache-2.0 | [neo4j-labs/create-context-graph](https://github.com/neo4j-labs/create-context-graph/blob/HEAD/docs/static/img/linear-graph-schema.excalidraw) |
| `patterns/04-route-layout-tree.excalidraw` | A route and layout tree: pages, services and components joined by bound arrows. | 58 | 12 | 12 | 25 | MIT | [aurorascharff/next15-remix-jokes-rebuild](https://github.com/aurorascharff/next15-remix-jokes-rebuild/blob/HEAD/jokes.excalidraw) |
| `patterns/05-process-flow-steps.excalidraw` | A numbered process flow in framed sections, each step bound to the next. | 74 | 11 | 11 | 24 | MIT | [jluo41/Tools](https://github.com/jluo41/Tools/blob/HEAD/plugins/haipipe-toolkit/servers/_old/workbench-cowork/guide/methods.excalidraw) |
| `patterns/06-service-architecture.excalidraw` | A service architecture: client, database, observability, ingress, cluster and API paths. | 72 | 15 | 15 | 23 | Apache-2.0 | [guillempuche/demo-openfga-in-unikraft](https://github.com/guillempuche/demo-openfga-in-unikraft/blob/HEAD/docs/repos/openfga/docs/architecture/architecture.excalidraw) |
| `patterns/07-pipeline-architecture.excalidraw` | A CLI, server and cloud-worker pipeline linked by labelled gRPC calls. | 46 | 11 | 11 | 20 | MIT | [renatus-cartesius/reconswarm](https://github.com/renatus-cartesius/reconswarm/blob/HEAD/arch.excalidraw) |
| `patterns/08-concept-map.excalidraw` | A concept map with a central idea and labelled branches. | 146 | 12 | 12 | 18 | MIT | [chakra-ui/panda](https://github.com/chakra-ui/panda/blob/HEAD/idea.excalidraw) |
| `patterns/09-feedback-loop.excalidraw` | A governance cycle with a feedback loop back to an earlier step. Bound arrows, one loop. | 41 | 13 | 13 | 16 | MIT | [qingye-lab/hengmu](https://github.com/qingye-lab/hengmu/blob/HEAD/diagrams/en/hengmu-governance-loop.excalidraw) |
| `patterns/10-app-flow.excalidraw` | A user-action flow between UI boxes and the functions they call. | 88 | 20 | 16 | 15 | MIT | [nathanliow/opensol](https://github.com/nathanliow/opensol/blob/HEAD/opensol.excalidraw) |
| `patterns/11-layered-architecture.excalidraw` | A layered architecture: clients, scheduler and codec layers over a session store. | 47 | 6 | 6 | 15 | Apache-2.0 | [basecompute/superfluid](https://github.com/basecompute/superfluid/blob/HEAD/docs/assets/diagrams/architecture.excalidraw) |
| `patterns/12-dense-task-diagram.excalidraw` | A dense embedded-software diagram: many tasks, shared resources and 40+ bound arrows. | 152 | 42 | 40 | 14 | Apache-2.0 | [Churrosoft/OpenEFI](https://github.com/Churrosoft/OpenEFI/blob/HEAD/OpenEFI.excalidraw) |
| `patterns/13-swimlane-sync.excalidraw` | A swimlane sequence with USER, PROJECTION and BUTLER lanes and bound steps across lanes. | 61 | 10 | 10 | 14 | MIT | [tzeusy-org/butlers](https://github.com/tzeusy-org/butlers/blob/HEAD/docs/diagrams/modules/calendar-sync.excalidraw) |
| `patterns/14-extension-components.excalidraw` | Extension components and providers around a base, linked by bound arrows. | 47 | 4 | 4 | 13 | MIT | [ckb-js/nexus](https://github.com/ckb-js/nexus/blob/HEAD/docs/assets/nexus-arch.excalidraw) |
| `patterns/15-multi-actor-flow.excalidraw` | Several actors send bundles to builders. Parallel flows converge on one block. | 116 | 17 | 17 | 11 | CC-BY-4.0 | [danielrachi1/diagrams](https://github.com/danielrachi1/diagrams/blob/HEAD/backup/flashbots-architecture.excalidraw) |
| `patterns/16-dependency-contracts.excalidraw` | A contract and its implementations, with dependency arrows between editor and runtime parts. | 55 | 16 | 15 | 11 | Apache-2.0 | [T3sT3ro/SdfManipulator](https://github.com/T3sT3ro/SdfManipulator/blob/HEAD/docs/SDF-builder-architecture.excalidraw) |
| `patterns/17-adapter-topology.excalidraw` | A sync adapter topology with a broker, instances and protocol endpoints. | 107 | 18 | 16 | 10 | Apache-2.0 | [litesql/ha](https://github.com/litesql/ha/blob/HEAD/ha.excalidraw) |
| `patterns/18-serverless-architecture.excalidraw` | A serverless architecture: API gateway, functions, storage and third-party hooks. | 119 | 12 | 12 | 5 | MIT | [Andrewp2/nexus](https://github.com/Andrewp2/nexus/blob/HEAD/architecture.excalidraw) |
| `patterns/19-block-datapath.excalidraw` | A hardware-style block diagram: ALU, registers, buses and a sequencer. | 67 | 22 | 20 | 10 | MIT | [msiddalingaiah/Centurion](https://github.com/msiddalingaiah/Centurion/blob/HEAD/datapath.excalidraw) |
| `patterns/20-nested-resolution.excalidraw` | A small nested workflow with elbow arrows. Good for a compact pattern. | 61 | 33 | 33 | 0 | MIT | [hetida/hetida-designer](https://github.com/hetida/hetida-designer/blob/HEAD/docs/diagrams/resolve_execution_component_imports.excalidraw) |
| `patterns/21-review-loop.excalidraw` | A review loop with a decision (approved?) and a depth-limited feedback path. | 48 | 9 | 5 | 0 | Apache-2.0 | [crewplaneai/crewplane](https://github.com/crewplaneai/crewplane/blob/HEAD/docs/images/review-loops/review-loop-depth.excalidraw) |
| `patterns/22-api-deployment.excalidraw` | A deployment with an API, auth service, workers and a database, with authenticated flows. | 104 | 7 | 7 | 0 | MIT | [langchain-ai/docs](https://github.com/langchain-ai/docs/blob/HEAD/src/langsmith/images/langgraph-cloud-architecture.excalidraw) |
| `patterns/23-data-model-keys.excalidraw` | An entity-relationship model with primary and foreign keys and elbow connectors. | 127 | 9 | 9 | 0 | MIT | [FehFialho/ThePixeler](https://github.com/FehFialho/ThePixeler/blob/HEAD/Docs/ThePixeler.excalidraw) |

## Anti-patterns

| File | What is wrong | Caught by the artifact tools |
|---|---|---|
| `anti-patterns/01-arrow-glyphs-as-text.excalidraw` | Every connection is a text element holding an arrow character. It looks connected but is not: nothing moves with its shapes, and a reader or a check sees only text. | yes: text that is only an arrow character |
| `anti-patterns/02-arrows-without-points.excalidraw` | Arrows have x, y and width/height but no points array, so there is no path to draw. The agent's writes of this kind are refused by the artifact tools. | yes: an arrow with no points |
| `anti-patterns/03-unbound-arrows.excalidraw` | The arrows are drawn in the right places but are not bound to their shapes. Moving a box leaves its arrows behind. | no: study only |
| `anti-patterns/04-dangling-binding.excalidraw` | Three arrows are bound to an element id that is not in the scene. Excalidraw cannot follow the binding, so the arrow ends are not attached. | no: study only |
| `anti-patterns/05-floating-labels.excalidraw` | Labels sit at the right coordinates but are not contained by their shapes (containerId is null). Moving or resizing a box leaves its label behind. | no: study only |
| `anti-patterns/06-duplicate-ids.excalidraw` | Two shapes share one id, and the id of the shape that was renamed is left in two bindings that now point nowhere. Bindings and edits can attach to the wrong element. | no: study only |

## Real-world sightings (links only, not copied)

- [digitalinclusion: arrows without points](https://github.com/brtrdkeller/digitalinclusion/blob/HEAD/assets/schemas/montee-competence-ideal.excalidraw), no licence stated.
- [rgodavarthi7/Diagram_Generator: arrows without points](https://github.com/rgodavarthi7/Diagram_Generator/blob/HEAD/data/diagrams/run_006/diagram_01.excalidraw), no licence stated.
- [logicalmethods.ai: an arrow character as text](https://github.com/jkorb/logicalmethods.ai/blob/HEAD/assets/img/drawings/sources/la_logic_math.excalidraw), no licence stated.
