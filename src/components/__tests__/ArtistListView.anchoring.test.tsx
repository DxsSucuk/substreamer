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
jest.mock('../ArtistRow', () => ({ ArtistRow: () => null }));
jest.mock('../ArtistCard', () => ({ ArtistCard: () => null }));
jest.mock('../AlphabetScroller', () => ({ AlphabetScroller: () => null }));

import React from 'react';
import { render } from '@testing-library/react-native';

import type { ArtistID3 } from 'subsonic-api';

import { ArtistListView, artistIdentity } from '../ArtistListView';

const items: ArtistID3[] = [{ id: 'a1', name: 'A', albumCount: 1 }];

/** A list whose data is replaced must turn FlashList's scroll anchoring off; an appending
 *  (keyset) list keeps FlashList's default. */
describe('ArtistListView — scroll anchoring', () => {
  it('turns anchoring off for a list that replaces its items', () => {
    render(<ArtistListView items={items} toArtist={artistIdentity} replacesItems />);
    expect(mockListProps?.maintainVisibleContentPosition).toEqual({ disabled: true });
  });

  it("leaves FlashList's default otherwise", () => {
    render(<ArtistListView items={items} toArtist={artistIdentity} />);
    expect(mockListProps?.maintainVisibleContentPosition).toBeUndefined();
  });
});
