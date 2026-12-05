// A timer due after 5 seconds still runs (#61: the recorder stopped waiting at 3)
console.log('waiting');
setTimeout(() => console.log('five seconds later'), 5000);
setTimeout(() => console.log('one second later'), 1000);
