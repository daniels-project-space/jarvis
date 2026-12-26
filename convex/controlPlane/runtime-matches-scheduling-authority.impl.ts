import { projectedSchedulingBindingMatches, type SchedulingBinding } from "../../src/lib/work-scheduler";

export function runtimeMatchesSchedulingAuthority(runtime: any, authority: {
  binding: SchedulingBinding;
  admission: any;
  digest: string;
}) {
  return runtime?.schedulingBound === true
    && runtime?.dispatchReady === true
    && projectedSchedulingBindingMatches(
      runtime,
      authority.binding,
      authority.admission._id,
      authority.digest,
    );
}

