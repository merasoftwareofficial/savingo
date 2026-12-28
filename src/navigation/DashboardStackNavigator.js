import React from 'react';
import {createNativeStackNavigator} from '@react-navigation/native-stack';

import AllAccountsScreen from '../screens/AllAccountsScreen';

const Stack = createNativeStackNavigator();

const DashboardStackNavigator = ({route}) => {
  const {user, showTutorial} = route.params || {};

  return (
    <Stack.Navigator
      screenOptions={{
        headerShown: false,
        animation: 'slide_from_right',
      }}>
      <Stack.Screen
        name="AccountsHome"
        component={AllAccountsScreen}
        initialParams={{user, showTutorial}}
      />
    </Stack.Navigator>
  );
};

export default DashboardStackNavigator;
