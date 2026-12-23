import AsyncStorage from '@react-native-async-storage/async-storage';
import {isTabSwipeHintKey} from '../utils/tabSwipe';

// Authentication cleanup removes user data but keeps this device's one-time hints.
export const clearStorageKeepingOnboarding = async () => {
  const keys = await AsyncStorage.getAllKeys();
  const removable = keys.filter(key => !isTabSwipeHintKey(key));
  if (removable.length) await AsyncStorage.multiRemove(removable);
};
