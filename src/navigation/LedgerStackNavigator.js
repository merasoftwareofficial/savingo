import React from 'react';
import {createNativeStackNavigator} from '@react-navigation/native-stack';

import LedgerScreen from '../screens/LedgerScreen';

const Stack = createNativeStackNavigator();

const LedgerStackNavigator = () => {
  return (
    <Stack.Navigator
      screenOptions={{
        headerShown: false,
        animation: 'slide_from_right',
      }}>
      <Stack.Screen name="LedgerHome" component={LedgerScreen} />
    </Stack.Navigator>
  );
};

export default LedgerStackNavigator;
