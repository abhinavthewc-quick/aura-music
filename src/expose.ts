import { $, state } from './core/state';
import { currentRadioQuery } from './features/radio';
import { toast } from './core/dom';
import { navClick, goTab } from './ui/nav';
import { playSong } from './features/player';
import { openTrackMenu, playTrackSequence, playWebResult, queueTrackAction } from './features/queue';
import {
  closeEditModal, importLocalAudio, refreshLibraryPreview, retryCatalog, saveEditedTrack,
  setLibView, toggleFavorite, toggleStatsPanel,
} from './features/library';
import {
  closeSearch, goToSearchCategory, openSearch, runSearchChip,
} from './features/search';
import { renderAuraPicks, resumeLastPlayed, shuffleAll } from './features/home';
import { closeSleepTimer, openSleepTimer, sleepTimerOk, sleepTimerReset } from './features/sleep-timer';
import {
  changeProfileName, closeHelp, logoutUser, openHelp, openSettings,
} from './features/settings';
import {
  openAbout, openEffects, openRadioEffectsTab, setRadioSegment, toggleAmbientLayer,
} from './features/ambience';
import { openArtist, shuffleArtist } from './features/library';
import {
  addTrackToPlaylist, closePlaylistModal, closePlaylistPicker, deletePlaylist,
  drawerPlaylistTap, openPlaylistModal, openPlaylistPage, openPlaylistPicker,
  playPlaylist, playlistPageMore, playlistPageShare, removeTrackFromPlaylist,
  renderPlaylistsPage, submitPlaylistModal, updatePlaylistCta,
} from './features/playlists';
import {
  closeRadioSheetThen, loadRadioStations, radioMenuCopy, radioMenuShare,
  radioMenuSite, stopRadio, toggleRadioPlay,
} from './features/radio';

// Inline HTML event handlers (onclick="...") resolve identifiers on the global
// object, so everything they reference must be exposed here.
Object.assign(globalThis, {
  $, state, toast,
  navClick, goTab, openPlaylistPage, renderPlaylistsPage,
  openPlaylistModal, closePlaylistModal, submitPlaylistModal, updatePlaylistCta,
  addTrackToPlaylist, removeTrackFromPlaylist, playPlaylist, deletePlaylist,
  openPlaylistPicker, closePlaylistPicker, playlistPageShare, playlistPageMore, drawerPlaylistTap,
  playSong,
  queueTrackAction, openTrackMenu, playTrackSequence, playWebResult,
  closeEditModal, importLocalAudio, refreshLibraryPreview, retryCatalog, saveEditedTrack,
  setLibView, toggleFavorite, toggleStatsPanel,
  goToSearchCategory, runSearchChip, openSearch, closeSearch,
  renderAuraPicks, resumeLastPlayed, shuffleAll,
  openSleepTimer, closeSleepTimer, sleepTimerReset, sleepTimerOk,
  changeProfileName, closeHelp, logoutUser, openHelp, openSettings,
  openAbout, openEffects, openRadioEffectsTab, setRadioSegment, toggleAmbientLayer,
  openArtist, shuffleArtist,
  closeRadioSheetThen, loadRadioStations, radioMenuCopy, radioMenuShare,
  radioMenuSite, stopRadio, toggleRadioPlay,
});

// Read-only accessors for state members referenced from inline handlers.
Object.defineProperty(globalThis, 'songs', { get: () => state.songs, configurable: true });
Object.defineProperty(globalThis, 'currentIndex', { get: () => state.currentIndex, configurable: true });
Object.defineProperty(globalThis, 'currentRadioQuery', { get: () => currentRadioQuery, configurable: true });
