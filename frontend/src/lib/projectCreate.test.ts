import { describe, expect, it } from 'vitest';
import { projectCreateBody } from './api';

describe('projectCreateBody', () => {
  it('omits the folder when it is missing or blank', () => {
    expect(projectCreateBody('Kingfisher')).toEqual({ name: 'Kingfisher' });
    expect(projectCreateBody('Kingfisher', undefined)).toEqual({ name: 'Kingfisher' });
    expect(projectCreateBody('Kingfisher', '   ')).toEqual({ name: 'Kingfisher' });
  });

  it('sends a trimmed path when the new project has a first folder', () => {
    expect(projectCreateBody('Kingfisher', '  D:\\Docs\\html  ')).toEqual({
      name: 'Kingfisher',
      path: 'D:\\Docs\\html',
    });
  });
});
