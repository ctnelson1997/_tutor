// performance.now(), which a browser worker has (#61: the recorder's worker had none).
// The times stay in a function: no global shows a value that differs from run to run.
function timeLoop() {
  const t0 = performance.now();
  let sum = 0;
  for (let i = 0; i < 1000; i++) sum += i;
  const t1 = performance.now();
  return [typeof t0, t1 >= t0, sum];
}
console.log(...timeLoop());
