import { Transform } from "node:stream";
import { StringDecoder } from "node:string_decoder";

/**
 * Turns a byte stream into a stream of newline-delimited strings.
 *
 * Two things this deliberately handles, because both are where naive
 * line splitting breaks:
 *   1. A chunk boundary can fall inside a multi-byte UTF-8 character, so bytes
 *      are decoded with StringDecoder instead of chunk.toString().
 *   2. A chunk boundary can fall inside a line, so the unfinished tail is
 *      carried over and only emitted once the newline arrives (or on flush).
 *
 * `maxLineLength` bounds the carry-over buffer so one malformed line cannot
 * grow without limit.
 */
export function createLineSplitter({ maxLineLength = 64 * 1024 } = {}) {
  const decoder = new StringDecoder("utf8");
  let remainder = "";

  const pushLine = (line, push) => {
    const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (trimmed.length > maxLineLength) {
      throw new Error(`Line exceeds ${maxLineLength} characters`);
    }
    push(trimmed);
  };

  return new Transform({
    readableObjectMode: true,
    transform(chunk, _encoding, callback) {
      try {
        remainder += decoder.write(chunk);
        let newlineIndex = remainder.indexOf("\n");
        while (newlineIndex !== -1) {
          pushLine(remainder.slice(0, newlineIndex), (line) => this.push(line));
          remainder = remainder.slice(newlineIndex + 1);
          newlineIndex = remainder.indexOf("\n");
        }
        if (remainder.length > maxLineLength) {
          throw new Error(`Line exceeds ${maxLineLength} characters`);
        }
        callback();
      } catch (error) {
        callback(error);
      }
    },
    flush(callback) {
      try {
        remainder += decoder.end();
        if (remainder.length > 0) {
          pushLine(remainder, (line) => this.push(line));
        }
        remainder = "";
        callback();
      } catch (error) {
        callback(error);
      }
    },
  });
}
