jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

jest.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({
    colors: { background: '#000', primary: '#f60', textPrimary: '#fff', textSecondary: '#888' },
  }),
}));

jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  useSharedValue: () => ({ value: 0 }),
  useAnimatedStyle: () => ({}),
}));

/** Records the props the list hands FlashList. */
let mockListProps: { maintainVisibleContentPosition?: { disabled?: boolean } } | undefined;
jest.mock('@shopify/flash-list', () => {
  const React = require('react');
  return {
    FlashList: React.forwardRef(function MockFlashList(props: typeof mockListProps) {
      mockListProps = props;
      return null;
    }),
  };
});
jest.mock('../AlbumRow', () => ({ AlbumRow: () => null }));
jest.mock('../AlbumCard', () => ({ AlbumCard: () => null }));
jest.mock('../AlphabetScroller', () => ({ AlphabetScroller: () => null }));

import React from 'react';
import { render } from '@testing-library/react-native';

import type { AlbumID3 } from 'subsonic-api';

import { AlbumListView, albumIdentity } from '../AlbumListView';

const items: AlbumID3[] = [
  { id: 'al1', name: 'A', songCount: 1, duration: 1, created: new Date(0) },
];

/** A list whose data is replaced must turn FlashList's scroll anchoring off; an appending
 *  (keyset) list keeps FlashList's default. */
describe('AlbumListView — scroll anchoring', () => {
  it('turns anchoring off for a list that replaces its items', () => {
    render(<AlbumListView items={items} toAlbum={albumIdentity} replacesItems />);
    expect(mockListProps?.maintainVisibleContentPosition).toEqual({ disabled: true });
  });

  it("leaves FlashList's default otherwise", () => {
    render(<AlbumListView items={items} toAlbum={albumIdentity} />);
    expect(mockListProps?.maintainVisibleContentPosition).toBeUndefined();
  });
});
