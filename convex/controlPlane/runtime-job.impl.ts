
export function runtimeJob(row: any) {
  return {
    ...row,
    _id: row.jobId,
    log: "",
    checkpoint: null,
  };
}

