import { describe, it, expect } from 'vitest';
import { isMessageUuid, MESSAGE_UUID_PATTERN } from '../signal';

describe('message UUID (issue #158)', () => {
  it('accepts canonical v4 UUIDs in either case', () => {
    expect(isMessageUuid('3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f')).toBe(true);
    expect(isMessageUuid('3F2B8C1E-9D4A-4F6B-8A2C-1E3D5B7A9C0F')).toBe(true);
  });

  it('rejects empty, malformed, wrong-version and non-string values', () => {
    expect(isMessageUuid('')).toBe(false);
    expect(isMessageUuid(undefined)).toBe(false);
    expect(isMessageUuid(42)).toBe(false);
    // Not v4
    expect(isMessageUuid('3f2b8c1e-9d4a-1f6b-8a2c-1e3d5b7a9c0f')).toBe(false);
    // Bad variant nibble
    expect(isMessageUuid('3f2b8c1e-9d4a-4f6b-7a2c-1e3d5b7a9c0f')).toBe(false);
    // Truncated / wrong length
    expect(isMessageUuid('3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0')).toBe(false);
    // Legacy generated ids are not message UUIDs
    expect(isMessageUuid('u_abc123')).toBe(false);
    expect(MESSAGE_UUID_PATTERN.test('3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f')).toBe(true);
  });
});
