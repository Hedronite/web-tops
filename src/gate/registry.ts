import { coverageLayer } from "../layers/coverage/index.ts";
import { crapLayer } from "../layers/crap/index.ts";
import { yamlCatalog } from "../laws/layer/catalog.ts";
import { lawsLayer } from "../laws/layer/index.ts";
import { mutationLayer } from "../layers/mutation/index.ts";
import { hygieneLayer } from "../layers/hygiene/index.ts";
import { testsLayer } from "../layers/tests/index.ts";
import { buildOutputLayer } from "./build-output.ts";
import { customLayer } from "../layers/custom/index.ts";
import { unmappedCustomLayer } from "./stubs.ts";
import type { CustomLayer } from "../config/types.ts";
import type { CustomLayerEntry, GateConfig, Layer } from "./types.ts";

function isMappedCustom(entry: CustomLayerEntry): entry is CustomLayer {
  return "command" in entry && "report" in entry && entry.command !== "" && entry.report !== "";
}

/** The layers of one run: the seven built-ins and the config's custom layers, in gate order. */
export function buildRegistry(config: GateConfig): Layer[] {
  const custom = config.custom.map((entry) =>
    isMappedCustom(entry) ? customLayer(entry) : unmappedCustomLayer(entry.id, entry.tier),
  );
  return [
    hygieneLayer,
    testsLayer,
    coverageLayer,
    crapLayer,
    mutationLayer,
    buildOutputLayer(),
    ...custom,
    lawsLayer(yamlCatalog),
  ];
}
