import { Component, EventEmitter, Input, Output, OnInit } from '@angular/core';
import { View, ViewType, ViewTreeNode, ViewProperty } from '../../_models/hmi';
import { TranslateService } from '@ngx-translate/core';
import { ConfirmDialogComponent, ConfirmDialogData } from '../../gui-helpers/confirm-dialog/confirm-dialog.component';
import { MatDialog } from '@angular/material/dialog';
import { ProjectService } from '../../_services/project.service';
import { ViewPropertyComponent, ViewPropertyType } from '../view-property/view-property.component';
import { EditNameComponent, EditNameData } from '../../gui-helpers/edit-name/edit-name.component';
import * as FileSaver from 'file-saver';
import { Utils } from '../../_helpers/utils';

/**
 * Hierarchical view tree for the editor left panel.
 *
 * Design notes (differs from the PRO build, which only ships a tree):
 *  - Optional search filter that flattens to matching views.
 *  - Collapse-all / expand-all and per-folder view counters.
 *  - Folder create / rename / delete; deleting a folder re-parents its views to root
 *    instead of deleting them (safer than losing screens).
 *  - Views are attached to folders via View.treeNodeId; views with no/unknown id stay at root.
 *
 * The tree itself is persisted through ProjectService.setViewTree() (cmd 'viewtree').
 */
@Component({
    selector: 'app-editor-views-tree',
    templateUrl: './editor-views-tree.component.html',
    styleUrls: ['./editor-views-tree.component.scss']
})
export class EditorViewsTreeComponent implements OnInit {

    @Input() views: View[] = [];
    @Input() tree: ViewTreeNode[] = [];
    @Input('select') set select(view: View) {
        this.currentView = view;
        if (view?.treeNodeId) {
            this.expandPathTo(view.treeNodeId);
        }
    }
    @Output() selected: EventEmitter<View> = new EventEmitter<View>();
    @Output() viewPropertyChanged: EventEmitter<View> = new EventEmitter<View>();
    @Output() cloneView: EventEmitter<View> = new EventEmitter<View>();
    @Output() treeChanged: EventEmitter<ViewTreeNode[]> = new EventEmitter<ViewTreeNode[]>();

    currentView: View = null;
    /** view targeted by the shared context menu */
    menuTarget: View = null;
    filter = '';
    /** ids of folders currently collapsed */
    collapsed = new Set<string>();
    dragView: View = null;

    cardViewType = ViewType.cards;
    svgViewType = ViewType.svg;
    mapsViewType = ViewType.maps;

    constructor(private projectService: ProjectService,
        private translateService: TranslateService,
        public dialog: MatDialog) { }

    ngOnInit() {
        // folders default to expanded unless explicitly collapsed in the persisted data
        this.walk(this.tree, n => { if (n.expanded === false) { this.collapsed.add(n.id); } });
    }

    // ---------- helpers ----------

    private walk(nodes: ViewTreeNode[], fn: (n: ViewTreeNode) => void) {
        for (const n of nodes || []) {
            fn(n);
            this.walk(n.children, fn);
        }
    }

    private findNode(nodes: ViewTreeNode[], id: string): ViewTreeNode | null {
        for (const n of nodes || []) {
            if (n.id === id) { return n; }
            const hit = this.findNode(n.children, id);
            if (hit) { return hit; }
        }
        return null;
    }

    private expandPathTo(folderId: string) {
        // expand every ancestor so the selected view is visible
        this.walk(this.tree, n => {
            if (this.nodeContains(n, folderId)) {
                this.collapsed.delete(n.id);
            }
        });
        this.collapsed.delete(folderId);
    }

    private nodeContains(node: ViewTreeNode, id: string): boolean {
        for (const c of node.children || []) {
            if (c.id === id || this.nodeContains(c, id)) { return true; }
        }
        return false;
    }

    isCollapsed(node: ViewTreeNode): boolean {
        return this.collapsed.has(node.id);
    }

    toggle(node: ViewTreeNode, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        if (this.collapsed.has(node.id)) {
            this.collapsed.delete(node.id);
            node.expanded = true;
        } else {
            this.collapsed.add(node.id);
            node.expanded = false;
        }
        this.saveTree();
    }

    collapseAll() {
        this.walk(this.tree, n => { this.collapsed.add(n.id); n.expanded = false; });
        this.saveTree();
    }

    expandAll() {
        this.collapsed.clear();
        this.walk(this.tree, n => { n.expanded = true; });
        this.saveTree();
    }

    /** views directly inside a folder */
    viewsIn(folderId: string): View[] {
        return this.sorted(this.views.filter(v => v.treeNodeId === folderId));
    }

    /** views without a folder (or pointing at a deleted one) */
    rootViews(): View[] {
        return this.sorted(this.views.filter(v => !v.treeNodeId));
    }

    private sorted(list: View[]): View[] {
        return [...list].sort((a, b) => (a.name > b.name ? 1 : a.name < b.name ? -1 : 0));
    }

    countIn(node: ViewTreeNode): number {
        let n = this.viewsIn(node.id).length;
        for (const c of node.children || []) {
            n += this.countIn(c);
        }
        return n;
    }

    // ---------- search ----------

    get isFiltering(): boolean {
        return !!this.filter && this.filter.trim().length > 0;
    }

    /** flat list of views matching the filter, shown instead of the tree */
    get filteredViews(): View[] {
        const q = this.filter.trim().toLowerCase();
        return this.sorted(this.views.filter(v =>
            v.name.toLowerCase().includes(q) ||
            (this.folderPath(v.treeNodeId) || '').toLowerCase().includes(q)));
    }

    folderPath(folderId?: string): string {
        if (!folderId) { return ''; }
        const parts: string[] = [];
        const seek = (nodes: ViewTreeNode[], trail: string[]): boolean => {
            for (const n of nodes || []) {
                const next = [...trail, n.name];
                if (n.id === folderId) { parts.push(...next); return true; }
                if (seek(n.children, next)) { return true; }
            }
            return false;
        };
        seek(this.tree, []);
        return parts.join(' / ');
    }

    // ---------- selection & view actions ----------

    onSelectView(view: View) {
        this.currentView = view;
        this.selected.emit(view);
    }

    isViewActive(view: View): boolean {
        return !!this.currentView && this.currentView.id === view.id;
    }

    viewIcon(view: View): string {
        switch (view.type) {
            case ViewType.cards: return 'dashboard';
            case ViewType.maps: return 'map';
            default: return 'image';
        }
    }

    onRenameView(view: View, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        const exist = this.views.filter(v => v.id !== view.id).map(v => v.name);
        this.dialog.open(EditNameComponent, {
            disableClose: true,
            position: { top: '60px' },
            data: <EditNameData>{ title: this.translateService.instant('dlg.docname-title'), name: view.name, exist: exist }
        }).afterClosed().subscribe(result => {
            if (result?.name) {
                view.name = result.name;
                this.projectService.setView(view, false);
            }
        });
    }

    onPropertyView(view: View, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        this.dialog.open(ViewPropertyComponent, {
            position: { top: '60px' },
            disableClose: true,
            data: <ViewPropertyType>{ name: view.name, type: view.type || ViewType.svg, profile: view.profile, property: view.property }
        }).afterClosed().subscribe(result => {
            if (result?.profile) {
                if (result.profile.height) { view.profile.height = parseInt(result.profile.height); }
                if (result.profile.width) { view.profile.width = parseInt(result.profile.width); }
                if (result.profile.margin >= 0) { view.profile.margin = parseInt(result.profile.margin); }
                view.profile.bkcolor = result.profile.bkcolor;
                if (result.property?.events) {
                    view.property ??= new ViewProperty();
                    view.property.events = result.property.events;
                }
                this.viewPropertyChanged.emit(view);
                this.onSelectView(view);
            }
        });
    }

    onCloneView(view: View, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        this.cloneView.emit(view);
    }

    onExportView(view: View, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        const blob = new Blob([JSON.stringify(view)], { type: 'text/plain;charset=utf-8' });
        FileSaver.saveAs(blob, `${view.name}.json`);
    }

    onCleanView(view: View, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        if (this.projectService.cleanView(view)) {
            this.onSelectView(view);
        }
    }

    onDeleteView(view: View, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        this.dialog.open(ConfirmDialogComponent, {
            position: { top: '60px' },
            data: <ConfirmDialogData>{ msg: this.translateService.instant('msg.view-remove', { value: view.name }) }
        }).afterClosed().subscribe(result => {
            if (result) {
                const i = this.views.findIndex(v => v.id === view.id);
                if (i >= 0) {
                    this.views.splice(i, 1);
                }
                this.currentView = null;
                if (this.views.length > 0) {
                    this.onSelectView(this.views[0]);
                }
                this.projectService.removeView(view);
            }
        });
    }

    // ---------- folder actions ----------

    onAddFolder(ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        this.dialog.open(EditNameComponent, {
            disableClose: true,
            position: { top: '60px' },
            data: <EditNameData>{ title: 'Folder', name: '', exist: this.allFolderNames() }
        }).afterClosed().subscribe(result => {
            if (result?.name) {
                this.tree.push({ id: Utils.getGUID('vt_'), name: result.name, children: [], expanded: true });
                this.saveTree();
            }
        });
    }

    private allFolderNames(): string[] {
        const names: string[] = [];
        this.walk(this.tree, n => names.push(n.name));
        return names;
    }

    onRenameFolder(node: ViewTreeNode, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        this.dialog.open(EditNameComponent, {
            disableClose: true,
            position: { top: '60px' },
            data: <EditNameData>{ title: 'Folder', name: node.name, exist: this.allFolderNames().filter(n => n !== node.name) }
        }).afterClosed().subscribe(result => {
            if (result?.name) {
                node.name = result.name;
                this.saveTree();
            }
        });
    }

    /** Deleting a folder keeps its views: they return to the root instead of being deleted. */
    onDeleteFolder(node: ViewTreeNode, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        const msg = `Delete folder "${node.name}"? Its ${this.countIn(node)} view(s) move back to the top level.`;
        this.dialog.open(ConfirmDialogComponent, {
            position: { top: '60px' },
            data: <ConfirmDialogData>{ msg }
        }).afterClosed().subscribe(result => {
            if (!result) { return; }
            const ids = new Set<string>();
            this.walk([node], n => ids.add(n.id));
            for (const v of this.views) {
                if (v.treeNodeId && ids.has(v.treeNodeId)) {
                    v.treeNodeId = undefined;
                    this.projectService.setView(v, false);
                }
            }
            // prune from the tree (the parent may be a nested folder)
            const detectAndPrune = (nodes: ViewTreeNode[]): boolean => {
                const i = nodes.findIndex(n => n.id === node.id);
                if (i >= 0) { nodes.splice(i, 1); return true; }
                for (const n of nodes) {
                    if (detectAndPrune(n.children)) { return true; }
                }
                return false;
            };
            detectAndPrune(this.tree);
            this.saveTree();
        });
    }

    // ---------- drag & drop ----------

    onViewDragStart(view: View) {
        this.dragView = view;
    }

    /** drop a view into a folder (or onto the root area with folderId=null) */
    onDropTo(node: ViewTreeNode, ev?: Event) {
        if (ev) { ev.stopPropagation(); }
        if (!this.dragView) { return; }
        this.dragView.treeNodeId = node?.id;
        this.projectService.setView(this.dragView, false);
        if (node) { this.collapsed.delete(node.id); }
        this.dragView = null;
        this.saveTree();
    }

    onDragEnd() {
        this.dragView = null;
    }

    // ---------- persist ----------

    private saveTree() {
        this.projectService.setViewTree(this.tree);
        this.treeChanged.emit(this.tree);
    }
}
