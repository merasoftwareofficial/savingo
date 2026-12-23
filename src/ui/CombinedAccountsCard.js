import React from 'react';
import {View, Text, StyleSheet} from 'react-native';
import {spacing, typography} from '../utils/theme';
import {useTheme} from '../context/ThemeContext';
import {withAlpha} from '../utils/color';
import {ACCOUNT_COLOR_MIGRATION_MAP} from './accountVisuals';
import Card from '../components/ui/Card';
import IconCircle from '../components/ui/IconCircle';
import ListRow from '../components/ui/ListRow';

// Accounts tab list: one rounded card per account type with a top-left corner badge.
const CombinedAccountsCard = ({
  sections,
  cardPeriodText,
  formatCurrency,
  onOpenAccount,
  onOpenContextMenu,
  renderAccountIcon,
}) => {
  const {colors} = useTheme();
  const visibleSections = sections.filter(section => section.accounts?.length > 0);
  if (visibleSections.length === 0) {
    return null;
  }

  return (
    <View style={styles.list}>
      {visibleSections.map(section => {
        const sectionColor = section.fallbackColor || colors.text.secondary;
        return (
          <Card key={section.title} padded={false} style={styles.card}>
            <View
              style={[
                styles.cardCornerBadge,
                {backgroundColor: withAlpha(sectionColor, 0.12)},
              ]}>
              <Text
                style={[styles.cardCornerBadgeText, {color: sectionColor}]}
                numberOfLines={1}>
                {section.title}
              </Text>
            </View>
            {section.accounts.map((account, index) => {
              const storedColor = account.icon_color
                ? ACCOUNT_COLOR_MIGRATION_MAP[account.icon_color] || account.icon_color
                : null;
              const accentColor = storedColor || sectionColor;
              return (
                <ListRow
                  key={account.id}
                  leading={
                    <IconCircle
                      size={40}
                      shape="circle"
                      background={accentColor}>
                      {renderAccountIcon(account.icon || section.fallbackIcon, 20, '#FFFFFF')}
                    </IconCircle>
                  }
                  title={account.account_name}
                  subtitle={cardPeriodText}
                  value={formatCurrency(section.getSecondaryValue(account))}
                  valueSubtitle={section.secondaryLabel}
                  leadingSize={40}
                  chevron
                  divider={index < section.accounts.length - 1}
                  onPress={() => onOpenAccount(account)}
                  onLongPress={() => onOpenContextMenu(account)}
                />
              );
            })}
          </Card>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  list: {
    gap: spacing.sm + 2,
  },
  card: {
    overflow: 'hidden',
  },
  cardCornerBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.md,
    paddingVertical: 4,
    borderBottomRightRadius: 10,
  },
  cardCornerBadgeText: {
    ...typography.caption,
    fontSize: 11,
    fontWeight: '700',
  },
});

export default React.memo(CombinedAccountsCard);
