// Keeps the program from looking for native code to load that It does not have.
//
// `ws`, which comes with the client that talks to the backend, looks for two optional native
// modules as it is loaded. It never comes with either, and works without them. But they are
// looked for in the folder the program was built in and in the folder it is run from, and a
// file found there is loaded into the program and run. On another machine either folder may be
// one that somebody else can make or write to. With these two set, `ws` does not look.
//
// `ws` reads them once, as it is loaded, so this is the first thing `main.ts` and `entry.ts`
// import, before anything that brings `ws` with it. One that is already set is left as it is.
process.env.WS_NO_BUFFER_UTIL ??= '1'
process.env.WS_NO_UTF_8_VALIDATE ??= '1'
