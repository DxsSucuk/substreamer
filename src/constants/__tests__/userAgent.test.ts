import { APP_USER_AGENT } from '../userAgent';

describe('APP_USER_AGENT', () => {
  it('names the app, its major version and the project URL', () => {
    expect(APP_USER_AGENT).toMatch(/^Substreamer\/\d+ \(\+https:\/\/github\.com\/ghenry22\/substreamer\)$/);
  });

  it('holds only characters an HTTP header value may carry', () => {
    expect(APP_USER_AGENT).toMatch(/^[\x20-\x7e]+$/);
  });
});
