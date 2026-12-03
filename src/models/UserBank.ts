import { Model, DataTypes } from 'sequelize';
import sequelize from '../config/db';
import { UserBankAttributes } from '@/types/UserBank';

interface UserBankModel extends UserBankAttributes, Model { }

const UserBank = sequelize.define<UserBankModel>('UserBank', {
    idUserBanks: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true
    },
    idUsers: {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    idBanks: {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    idBankBranches: {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    default: {
        type: DataTypes.ENUM('yes', 'no'),
        allowNull: false,
        defaultValue: 'no'
    },
    // 'removed' (migration 015): the investor removed this payout account. The
    // row stays because bookings record which account paid them.
    status: {
        type: DataTypes.ENUM('active', 'removed'),
        allowNull: false,
        defaultValue: 'active'
    },
    accountHolderName: {
        type: DataTypes.STRING,
        allowNull: false
    },
    accountNumber: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true
    },
    createdAt: {
        type: DataTypes.DATE,
        allowNull: false
    },
    updatedAt: {
        type: DataTypes.DATE,
        allowNull: false
    }
}, {
    tableName: 'user_banks',
    underscored: true,
    timestamps: true,
    // Removed accounts disappear from every list, login payload and ownership
    // check by default. Read them with UserBank.unscoped() where history
    // matters (booking details show the account a booking was paid from).
    //
    // When including this model, always set `required: false`. Sequelize adds
    // this scope's `where` to the include and then treats the include as
    // required (INNER JOIN), so the parent row disappears when it has no
    // active bank account. From 25 Nov to 3 Dec 2026 that made sign-in (phone,
    // Google, Apple) and GET /api/user fail for every user without one.
    defaultScope: { where: { status: 'active' } },
});

export default UserBank;