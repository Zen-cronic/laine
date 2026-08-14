// Direct module test of the on-demand catchment path (Valhalla + population).
import { residentsWithin, walkIsochrone } from "../src/server/catchment";

const c = await walkIsochrone(13.4034, 52.4977, 10);
if (!c) {
  console.log("berlin isochrone: FAIL (valhalla down?)");
  process.exit(1);
}
console.log("berlin isochrone: ok,", c.geometry.coordinates[0].length, "ring pts");
console.log("residents within 10-min walk:", await residentsWithin("berlin", c));
process.exit(0);
