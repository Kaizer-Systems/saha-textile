/** Dependency-injection tokens of the cluster helpers (droplet brief round 3), kept beside them. */
export const JOB_LEASES = Symbol('JobLeasePort');
export const JOB_RUNS = Symbol('JobRunRepository');
export const CHANGE_SIGNAL_PORT = Symbol('ChangeSignalPort');
export const SHARED_COUNTER_STORE = Symbol('SharedCounterStore');
export const CLUSTER_OPTIONS = Symbol('ClusterOptions');
/** This process's name in leases and run records: `<copy or host name>:<pid>:<8 hex>`, such as `api-2:1:0a1b2c3d`. */
export const CLUSTER_HOLDER = Symbol('ClusterHolder');
