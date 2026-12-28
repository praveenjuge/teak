export default {
  // eslint-disable-next-line teak/no-promise-code -- a Worker's own handler, with nothing bundled
  async fetch(request, env) {
    const { action, options } = await request.json();
    return env.BROWSER.quickAction(action, options);
  },
};
