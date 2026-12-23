const nested = (field, bytes) => Buffer.from([(field << 3) | 2, bytes.length, ...bytes]);
const country = (code, suffix) =>
  nested(
    1,
    Buffer.concat([
      nested(1, Buffer.from(code)),
      nested(2, Buffer.concat([nested(1, [127, 8, 21, suffix]), Buffer.from([16, 32])])),
    ]),
  );
export const testGeoData = () => Buffer.concat([country("CN", 1), country("JP", 2)]);
