// Puts each test that fails on the run's page on GitHub, where everyone can read it. Used beside Node's own reporter.
const escape = text => text.replaceAll('%', '%25').replaceAll('\r', '').replaceAll('\n', '%0A');
const inTitle = text => escape(text).replaceAll(':', '%3A').replaceAll(',', '%2C');

export default async function* annotate(events) {
  for await (const { type, data } of events) {
    // A group fails only because a test in it did
    if (type !== 'test:fail' || data.details.error?.failureType === 'subtestsFailed') continue;
    const cause = data.details.error?.cause ?? data.details.error;
    const text = String(cause?.stack ?? cause).slice(0, 3000);
    yield `::error title=${inTitle(data.name)}::${escape(text)}\n`;
  }
}
